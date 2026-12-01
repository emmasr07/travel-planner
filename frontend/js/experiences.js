// Experience list: shows the trip from GET /api/trips/{id}. While the backend researches, checks and verifies, it
// polls every 2 seconds and shows the steps; then it renders the experiences. Keep/Remove/Restore and time changes go
// to the API, which re-runs the checks and returns the trip with its totals (all money is counted in backend/budget.py).
// Swap (one kept card) and Quick search (a request for one day) start a search in the background; the page polls
// until its 2-3 options are checked and verified, shows them in one panel, and the user's pick goes to the API.
// Trip assistant (the chat in the side panel): planning is a loop, so the user can keep asking for changes in their own
// words. It writes no facts: free text becomes a quick search (sources + checks), the quick replies reuse Fit to budget,
// Swap, the questionnaire steps and Build my trip, and it reports what happened with the numbers the API returned.
// The conversation is kept per trip for this tab (sessionStorage), so it is still there after going back and forth.

(function () {
  const BUSY = ["researching", "checking", "verifying"];
  const POLL_MS = 2000;
  const GROUP_LABELS = { solo: "Solo", couple: "Couple", friends: "Friends", family: "Family", business: "Business" };
  const SLOT_LABELS = {
    early_morning: "Early morning", morning: "Morning", midday: "Midday", afternoon: "Afternoon",
    sunset: "Sunset", evening: "Evening", night: "Night"
  };
  const PROVIDERS = { viator: "Viator", geoapify: "Geoapify (OpenStreetMap)", web: "Web page", frankfurter: "Frankfurter" };
  const STATUS_TEXT = {
    researching: "Looking for experiences that match your answers.",
    checking: "Checking the schema, prices, dates, opening hours and ages.",
    verifying: "Double-checking every source."
  };

  const tripId = TP.tripId();
  const grid = document.getElementById("kept-grid");
  const removedList = document.getElementById("removed-list");
  const statusCard = document.getElementById("status");
  const budgetCard = document.getElementById("budget");
  const buildBtn = document.getElementById("build");
  const fitBtn = document.getElementById("fit");
  const actionError = document.getElementById("action-error");
  const panel = document.getElementById("search-panel");
  const quickCard = document.getElementById("quick-search");
  const quickForm = document.getElementById("chat-form");
  const quickRequest = document.getElementById("chat-input");
  const chatLog = document.getElementById("chat-log");
  const quickError = document.getElementById("quick-error");
  const quickGo = document.getElementById("quick-go");

  let trip = null;
  let editing = null;    // id of the card whose time is being changed
  let busy = false;      // a change is on its way to the API
  let dismissed = null;  // `started` of the search whose panel the user closed
  let polling = null;    // timer while a swap or quick search runs
  let offline = false;   // the last poll got no answer: the page keeps what it shows and tries again
  let chat = [];         // the conversation: { who: "you" | "bot", text, links: [{ label, href }], show }
  let searchSeen = null; // the latest search's state the chat has already talked about
  let pending = null;    // a request waiting for its day ("Which day?")
  let quiet = false;     // Fit to budget is removing several items: one chat message at the end, not one each

  // ---- helpers ----
  function esc(text) {
    return String(text ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Formats an amount the API or a source gave; never adds anything up.
  function money(amount, currency = "EUR") {
    return new Intl.NumberFormat("en-IE", {
      style: "currency", currency, minimumFractionDigits: 2, maximumFractionDigits: 2
    }).format(Number(amount));
  }

  function clockTime(iso) {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit", minute: "2-digit", timeZone: trip.profile.timezone || undefined
    }).format(new Date(iso));
  }

  function parseDate(s) {
    const [y, m, d] = s.split("-").map(Number);
    return new Date(Date.UTC(y, m - 1, d));
  }

  function shortDateRange(start, end) {
    const a = parseDate(start), b = parseDate(end);
    const fmt = (d, opts) => new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(d);
    if (start === end) return fmt(a, { day: "numeric", month: "short" });            // a one-day trip: "4 Dec"
    if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()) {
      return `${fmt(a, { day: "numeric" })}–${fmt(b, { day: "numeric", month: "short" })}`;
    }
    return `${fmt(a, { day: "numeric", month: "short" })} – ${fmt(b, { day: "numeric", month: "short" })}`;
  }

  // The destination as typed when the user used a capital letter; otherwise as the sources write it (an experience's
  // location.city with the same letters: "rome" -> "Rome"); else each word capitalised. Same rule as brochure.city_name.
  function cityName(t) {
    const typed = t.profile.destination.trim();
    if (typed !== typed.toLowerCase()) return typed;
    const plain = (s) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
      .replace(/[^\p{L}\p{N}\s]|_/gu, " ").split(/\s+/).filter(Boolean).join(" ");
    const found = (t.experiences || []).map((e) => e.location && e.location.city)
      .find((c) => c && plain(c) === plain(typed));
    return found || typed.split(/\s+/).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
  }

  function tripDayCount() {
    return Math.round((parseDate(trip.profile.end_date) - parseDate(trip.profile.start_date)) / 86400000) + 1;
  }

  // "Fri 4 Dec" for trip day n (day 1 = start date); calendar dates in UTC so no time zone shifts the day.
  function dayDate(n) {
    const d = parseDate(trip.profile.start_date);
    d.setUTCDate(d.getUTCDate() + n - 1);
    return new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(d);
  }

  function groupLabel(p) {
    return p.group_type === "solo" ? "Solo" : `${GROUP_LABELS[p.group_type]} (${p.group_size})`;
  }

  function duration(min) {
    const hours = min / 60;
    return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
  }

  function showError(message) {
    actionError.textContent = message ? message.charAt(0).toUpperCase() + message.slice(1) : "";
    actionError.hidden = !message;
  }

  function visible() {
    return trip.experiences.filter((e) => e.status !== "rejected");
  }

  // ---- loading the trip ----
  // A poll the server could not answer (restarting or down: no answer, or a 5xx) keeps what the page shows and tries
  // again in 2 s; any other answer (404: no such trip) is final. After a restart, a trip that was cut off comes back
  // as failed and says so.
  function lostConnection(error) {
    return error.status === 0 || error.status >= 500;
  }

  function connectionLost() {
    offline = true;
    showError("Lost the connection to the server: trying again…");
  }

  function connectionBack() {
    if (!offline) return;
    offline = false;
    showError("");
  }

  async function load() {
    try {
      trip = await TP.api.get(TP.tripPath(tripId));
    } catch (error) {
      if (lostConnection(error)) {
        connectionLost();
        setTimeout(load, POLL_MS);
        return;
      }
      showStatus("We couldn't load your trip", `${esc(error.message)} <a href="plan.html">Plan a new trip</a>.`);
      return;
    }
    connectionBack();
    render();
    if (BUSY.includes(trip.status)) setTimeout(load, POLL_MS);
    else if (searching()) pollSearch();
  }

  // While a search runs only its panel is redrawn, so a time being edited is not lost; once it ends, everything is.
  function pollSearch() {
    if (polling) return;
    polling = setTimeout(async () => {
      polling = null;
      try {
        trip = await TP.api.get(TP.tripPath(tripId));
      } catch (error) {
        if (lostConnection(error)) {
          connectionLost();
          pollSearch();
          return;
        }
        showError(error.message);
        return;
      }
      connectionBack();
      if (searching()) {
        renderSearch();
        pollSearch();
      } else {
        render();
      }
    }, POLL_MS);
  }

  function searching() {
    return Boolean(trip && trip.search && trip.search.status === "searching");
  }

  function showStatus(title, html, steps) {
    statusCard.innerHTML = `
      <h2>${esc(title)}</h2>
      <p class="muted">${html}</p>
      ${steps && steps.length ? `<ul class="plain">${steps.map((s) =>
        `<li class="caption">${esc(clockTime(s.at))} · ${esc(s.who)} · ${esc(s.text)}</li>`).join("")}</ul>` : ""}`;
    statusCard.hidden = false;
    grid.innerHTML = "";
    removedList.hidden = true;
    budgetCard.hidden = true;
    panel.hidden = true;
    quickCard.hidden = true;
  }

  // ---- rendering ----
  const CLOCK_ICON = '<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/><path d="M8 4.75V8l2.25 1.5"/></svg>';

  function timeBadge(e) {
    const s = e.schedule;
    const suggested = e.best_time && e.best_time.start === s.start;
    const slot = suggested ? SLOT_LABELS[e.best_time.slot] : "Your time";
    const length = e.duration_min ? `${s.start} · ${duration(e.duration_min)}` : `${s.start}–${s.end}`;
    const reason = suggested ? e.best_time.reason : "You picked this time";
    return `
      <button type="button" class="time-badge" data-action="edit-time" aria-label="Change the time of ${esc(e.name)}">
        <span class="when">${CLOCK_ICON}Day ${s.day} · ${esc(slot)}, ${esc(length)}</span>
        <span class="reason">${esc(reason)}</span>
      </button>`;
  }

  function timeEditor(e) {
    const s = e.schedule;
    const days = Array.from({ length: tripDayCount() }, (_, i) => i + 1).map((n) =>
      `<option value="${n}"${n === s.day ? " selected" : ""}>Day ${n} · ${esc(dayDate(n))}</option>`).join("");
    return `
      <div class="field-row">
        <label class="field">
          <span class="field-label">Day</span>
          <select class="input" data-edit="day">${days}</select>
        </label>
        <label class="field">
          <span class="field-label">Start</span>
          <input class="input" type="time" data-edit="start" value="${esc(s.start)}" step="300">
        </label>
      </div>
      <div class="actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="save-time">Save time</button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-time">Cancel</button>
      </div>`;
  }

  function sourceCaption(source) {
    if (!source) return "no source";
    return `${esc(PROVIDERS[source.provider] || source.provider)} · checked ${esc(clockTime(source.retrieved_at))}`;
  }

  // The price as the source states it, with its source and checked-at time; never a price without them.
  function priceRow(e) {
    const p = e.price;
    if (p.per === "free") {
      return `<span class="price">Free</span><span class="caption">${sourceCaption(p.source)}</span>`;
    }
    if (p.amount === null || p.amount === undefined || !p.source) {
      return '<span class="price">No price yet</span><span class="caption">No source states a price · not counted</span>';
    }
    const per = p.per === "group" ? "per group" : "per person";
    const inEuro = p.currency !== "EUR" && p.amount_eur !== null && p.fx
      ? ` · ${esc(money(p.amount_eur))} at the ${esc(p.fx.date)} rate (Frankfurter)` : "";
    const notConverted = p.currency !== "EUR" && p.amount_eur === null ? " · not converted, not counted" : "";
    // Which of the place's prices this is, as the source names it ("€16 · Adult (non-resident)").
    const label = p.label ? ` · ${esc(p.label)}` : "";
    return `<span class="price">${esc(money(p.amount, p.currency))}${label}</span>
      <span class="caption">${per} · ${sourceCaption(p.source)}${inEuro}${notConverted}</span>`;
  }

  function note(e) {
    if (e.status !== "to_check") return "";
    const warns = e.checks.filter((c) => c.result === "warn").map((c) => c.detail);
    const verdict = e.verdict && e.verdict.verdict !== "confirmed" ? [e.verdict.note] : [];
    const items = [...warns, ...verdict];
    return items.length ? `<p class="caption">To check: ${esc(items.join(" · "))}</p>` : "";
  }

  // Why Swap can't run now, or null when it can (the API allows a swap on a ready list, one search at a time).
  function swapBlock() {
    if (searching()) return "A search is running: wait for its options";
    if (trip.status === "done") return "Your brochure is built: keep or remove something first, then swap";
    if (trip.status !== "ready") return "Your list is not ready yet";
    return null;
  }

  function keptCard(e) {
    const name = esc(e.name);
    const block = swapBlock();
    const photo = e.photo_url
      ? `<img class="photo" src="${esc(e.photo_url)}" alt="">`
      : `<div class="photo photo-placeholder" role="img" aria-label="No photo of ${name}">Photo</div>`;
    return `
      <article class="card experience" data-id="${esc(e.id)}">
        ${photo}
        <div class="body">
          <div class="text">
            <h3 class="name">${name}</h3>
            <p class="desc">${esc(e.description || e.location.address || e.location.city)}</p>
          </div>
          ${editing === e.id ? timeEditor(e) : timeBadge(e)}
          <div class="price-row">${priceRow(e)}</div>
          <p class="why">${esc(e.why_fits.text)}</p>
          ${note(e)}
          <div class="actions">
            <button type="button" class="btn btn-secondary btn-sm is-on" aria-pressed="true" aria-label="Keep ${name}">Keep</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="remove" aria-label="Remove ${name}">Remove</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="swap" aria-label="Swap ${name}"${block ? ` aria-disabled="true" title="${esc(block)}"` : ""}>Swap</button>
          </div>
        </div>
      </article>`;
  }

  function removedCard(e) {
    // An alternative: a candidate the code left out to keep the pace, or because it is the same place as one you
    // keep (the user didn't remove it). For the same place, the overlap check says which ("Same place as …").
    const name = esc(e.name);
    const alt = e.user.alternative === true;
    const cost = e.cost_eur === null ? "not counted in your budget"
      : `${esc(money(e.cost_eur))} ${alt ? "if you add it" : "freed up"}`;
    const same = alt && e.user.same_as ? e.checks.find((c) => c.name === "overlap") : null;
    return `
      <article class="card experience is-removed" data-id="${esc(e.id)}">
        <div>
          <h3 class="name">${name}</h3>
          <p class="caption">${alt ? "Alternative" : "Removed"} · ${cost}</p>
          ${same ? `<p class="caption">${esc(same.detail)}</p>` : ""}
        </div>
        <button type="button" class="btn btn-secondary btn-sm btn-accent" data-action="restore" aria-label="Restore ${name}">Restore</button>
      </article>`;
  }

  function renderBudget(kept) {
    const t = trip.totals;
    const budget = Number(t.budget);
    document.getElementById("budget-used").textContent = money(t.used);
    document.getElementById("budget-of").textContent = `of ${money(t.budget)}`;
    document.getElementById("budget-per").textContent = t.per === "total" ? `total for ${t.group_size}` : "per person";
    // Bar width only: the totals themselves come from backend/budget.py.
    document.getElementById("budget-fill").style.width = `${Math.min(Number(t.used) / budget, 1) * 100}%`;
    document.getElementById("budget-left").textContent =
      t.over ? `${money(t.over_by)} over budget` : `${money(t.left)} left`;

    const track = document.getElementById("budget-track");
    track.setAttribute("aria-valuemax", t.budget);
    track.setAttribute("aria-valuenow", String(Math.min(Number(t.used), budget)));
    track.setAttribute("aria-valuetext", `${money(t.used)} of ${money(t.budget)}`);

    budgetCard.classList.toggle("is-over", t.over);
    buildBtn.disabled = t.over || t.kept === 0 || !["ready", "done"].includes(trip.status);
    fitBtn.hidden = !t.over;

    document.getElementById("kept-title").textContent = `Kept (${t.kept})`;
    document.getElementById("kept-list").innerHTML = kept.map((e) =>
      `<li><span>${esc(e.name)}</span><span class="cost">${e.cost_eur === null ? "no price" : esc(money(e.cost_eur))}</span></li>`
    ).join("");
    const notCounted = document.getElementById("not-counted");
    const n = t.not_counted.length;
    notCounted.textContent = n ? `${n} without a price ${n === 1 ? "is" : "are"} not counted.` : "";
    notCounted.hidden = n === 0;
    budgetCard.hidden = false;
  }

  function render() {
    renderAll();
    if (["ready", "done"].includes(trip.status)) {
      greet();
      followSearch();
    }
  }

  function renderAll() {
    const p = trip.profile;
    const city = cityName(trip);
    document.getElementById("title").textContent =
      BUSY.includes(trip.status) ? `Finding experiences in ${city}` : `Your experiences in ${city}`;
    const intro = `${shortDateRange(p.start_date, p.end_date)} · ${groupLabel(p)}`;

    if (BUSY.includes(trip.status)) {
      document.getElementById("subtitle").textContent = `${intro} · ${trip.status}…`;
      showStatus(trip.status.charAt(0).toUpperCase() + trip.status.slice(1), esc(STATUS_TEXT[trip.status]), trip.steps);
      return;
    }
    if (trip.status === "failed") {
      document.getElementById("subtitle").textContent = intro;
      showStatus("Something went wrong", `${esc(trip.error)}. <a href="plan.html">Try again</a>.`, trip.steps);
      return;
    }
    const shown = visible();
    if (shown.length === 0) {
      document.getElementById("subtitle").textContent = intro;
      const found = trip.experiences.length;      // all of them rejected, if any: hidden, never shown as fine
      showStatus("No experiences found",
        (found
          ? `We found ${found === 1 ? "one place" : `${found} places`} in ${esc(city)} for ` +
            `${esc(p.interests.join(", "))}, but ${found === 1 ? "it" : "all of them"} failed the checks, ` +
            "so nothing is shown, and we never invent one. "
          : `We found nothing in ${esc(city)} for ${esc(p.interests.join(", "))}, and we never invent one. `) +
        'Try widening your interests or your budget: <a href="plan.html">edit my answers</a>.');
      renderSearch();
      renderQuick();
      return;
    }

    statusCard.hidden = true;
    const kept = shown.filter((e) => e.user.status === "kept");
    const gone = shown.filter((e) => e.user.status !== "kept");
    const hidden = trip.experiences.length - shown.length;
    document.getElementById("subtitle").textContent =
      `${intro} · ${kept.length} picked for you` +
      (hidden ? `, ${hidden} hidden because ${hidden === 1 ? "it" : "they"} failed a check` : "") +
      (trip.mode === "demo" ? ". Demo data, not verified" : "") +
      ". Click a time to change it.";

    grid.innerHTML = kept.map(keptCard).join("");
    removedList.innerHTML = gone.map(removedCard).join("");
    removedList.hidden = gone.length === 0;
    renderBudget(kept);
    renderSearch();
    renderQuick();
  }

  // ---- Trip assistant ----
  const CHAT_KEY = "tp.chat." + tripId;
  const ANSWER_STEPS = [[2, "Dates"], [3, "Group"], [5, "Interests"], [6, "Budget"], [7, "Pace and notes"]];

  function loadChat() {
    try { chat = JSON.parse(sessionStorage.getItem(CHAT_KEY) || "[]"); } catch { chat = []; }
  }

  function saveChat() {
    try { sessionStorage.setItem(CHAT_KEY, JSON.stringify(chat.slice(-60))); } catch { /* storage blocked: kept for this page */ }
  }

  function say(who, text, extra) {
    chat.push({ who, text, ...(extra || {}) });
    saveChat();
    renderChat();
  }

  function renderChat() {
    chatLog.innerHTML = chat.map((m) => {
      const links = (m.links || []).map((l) =>
        `<a class="chip chip-sm" href="${esc(l.href)}">${esc(l.label)}</a>`).join("");
      const show = m.show ? '<button type="button" class="chip chip-sm" data-chat="show">Show the options</button>' : "";
      return `<li class="chat-msg chat-${m.who === "you" ? "you" : "bot"}">
        <span class="visually-hidden">${m.who === "you" ? "You" : "Trip assistant"}:</span>
        <p>${esc(m.text)}</p>${links || show ? `<div class="chat-links">${links}${show}</div>` : ""}</li>`;
    }).join("");
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function budgetLine() {
    const t = trip.totals;
    return t.over ? `${money(t.used)} of ${money(t.budget)}, ${money(t.over_by)} over budget`
      : `${money(t.used)} of ${money(t.budget)}, ${money(t.left)} left`;
  }

  function nameOf(id) {
    const e = trip.experiences.find((x) => x.id === id) || (trip.search && trip.search.options.find((x) => x.id === id));
    return e ? e.name : "That experience";
  }

  // The first time a ready list is shown: a short welcome that says nothing is final.
  function greet() {
    if (chat.length || !["ready", "done"].includes(trip.status)) return;
    const days = tripDayCount();
    say("bot", `Here's a first draft for ${days === 1 ? "your day" : `your ${days} days`} in ${cityName(trip)}: ` +
      `${trip.totals.kept} experiences, ${budgetLine()}. Nothing is final: tell me what to add (“a wine tasting on day 2”), ` +
      "or ask me to make it cheaper, change your answers or build your brochure.");
  }

  // Tells the user how the latest search went, once per change (not for a search that ended before this page opened).
  function followSearch() {
    const s = trip.search;
    const key = s ? `${s.started}|${s.status}|${s.picked || ""}` : "";
    if (searchSeen === null || key === searchSeen || !s) {
      searchSeen = key;
      return;
    }
    searchSeen = key;
    if (s.status === "failed") {
      say("bot", `The search didn't work: ${s.error}. Try again in a moment, or with other words.`);
    } else if (s.picked) {
      const was = s.kind === "swap" && s.for ? ` instead of ${nameOf(s.for)} (you can restore it below your list)` : ` on day ${s.day}`;
      say("bot", `Done: ${nameOf(s.picked)} is now in your plan${was}. Budget: ${budgetLine()}.`);
    } else if (s.status !== "searching") {
      const n = s.options.filter((o) => o.status !== "rejected").length;
      say("bot", n
        ? `I found ${n === 1 ? "one option" : `${n} options`} that passed the same checks as your list. ` +
          (n === 1 ? "It's at the top of the page: add it, or close the panel if it doesn't fit."
            : "They're at the top of the page: pick one, or close the panel if none fits.")
        : "Nothing I found passes the checks, and I never invent one. Try other words or another day.", { show: n > 0 });
    }
  }

  function replyTo(kind) {
    const t = trip.totals;
    if (kind === "add") {
      say("bot", "What would you like to add, and on which day? For example “a sunset boat tour on day 2” or “a food market”. " +
        "I'll search the sources and check what I find.");
    } else if (kind === "cheaper") {
      if (t.over) {
        say("bot", `You're ${money(t.over_by)} over budget. I'll propose what to remove, starting from the last added; ` +
          "nothing goes until you confirm.");
        fitBtn.click();
      } else {
        say("bot", `You're within budget: ${budgetLine()}. To spend less anyway, press Remove on anything you can skip, ` +
          "or Swap it for an alternative of a similar type.");
      }
    } else if (kind === "swap") {
      const block = swapBlock();
      say("bot", block ? `${block}.` : "Press Swap on the experience you'd like to replace. " +
        "I'll look for 2–3 checked alternatives of a similar type and price.");
    } else if (kind === "answers") {
      say("bot", "Which answer would you like to change? A new answer means a fresh search; this list stays one click " +
        "away under Experiences in the timeline at the top.",
        { links: ANSWER_STEPS.map(([n, label]) => ({ label, href: `plan.html?step=${n}` })) });
    } else if (kind === "brochure") {
      if (!buildBtn.disabled) {
        say("bot", "Great! Building your brochure and map…");
        buildBtn.click();
      } else if (t.over) {
        say("bot", `First we need to fit your budget (${budgetLine()}). Want me to propose what to remove? Pick “Make it cheaper”.`);
      } else {
        say("bot", t.kept === 0 ? "Keep at least one experience first." : "Your list isn't ready yet: one moment.");
      }
    }
  }

  // Free text: a few plain phrases map to the quick replies; anything else is a quick search on a day.
  function understand(text) {
    const lower = text.toLowerCase();
    if (/\b(cheaper|too expensive|over budget|save money|spend less)\b/.test(lower)) return { reply: "cheaper" };
    if (/\b(brochure|i'?m done|that'?s it|looks good|finished)\b/.test(lower)) return { reply: "brochure" };
    if (/\b(change|edit|update)\b.*\b(dates?|budget|interests?|group|answers?|pace|notes)\b/.test(lower)) return { reply: "answers" };
    if (/^(swap|replace)\b/.test(lower)) return { reply: "swap" };
    const match = lower.match(/\b(?:on\s+)?day\s*(\d{1,2})\b/);
    const day = match ? Number(match[1]) : tripDayCount() === 1 ? 1 : null;
    const request = (match ? text.slice(0, match.index) + text.slice(match.index + match[0].length) : text)
      .replace(/\s{2,}/g, " ").replace(/^[\s,.;:-]+|[\s,.;:-]+$/g, "");
    return { day, request };
  }

  // ---- swap and quick search ----
  function optionCard(o, s) {
    const sch = o.schedule;
    const unit = trip.totals.per === "total" ? "for the group" : "per person";
    const cost = o.cost_eur === null ? "Not counted in your budget" : `${esc(money(o.cost_eur))} in your budget (${unit})`;
    return `
      <article class="card option">
        <div class="text">
          <h3 class="name">${esc(o.name)}</h3>
          <p class="desc">${esc(o.description || o.location.address || o.location.city)}</p>
        </div>
        <p class="option-when">Day ${sch.day} · ${esc(sch.start)}–${esc(sch.end)}</p>
        <div class="price-row">${priceRow(o)}</div>
        <p class="caption">${cost}</p>
        <p class="why">${esc(o.why_fits.text)}</p>
        ${note(o)}
        <button type="button" class="btn btn-primary btn-sm" data-pick="${esc(o.id)}"
          aria-label="${s.kind === "swap" ? `Swap for ${esc(o.name)}` : `Add ${esc(o.name)} to day ${s.day}`}">${s.kind === "swap" ? "Swap for this" : `Add to day ${s.day}`}</button>
      </article>`;
  }

  // One panel for the latest search (trip.search): running, failed, its options, or what was picked.
  function renderSearch() {
    const s = trip.search;
    if (!s || dismissed === s.started || !["ready", "done"].includes(trip.status)) {
      panel.hidden = true;
      panel.innerHTML = "";
      return;
    }
    const forItem = s.for ? trip.experiences.find((e) => e.id === s.for) : null;
    const title = s.kind === "swap"
      ? `Alternatives to ${forItem ? forItem.name : "an experience"}` : `Ideas for day ${s.day}: “${s.request}”`;
    let body;
    if (s.status === "searching") {
      const since = new Date(s.started);
      const steps = trip.steps.filter((st) => new Date(st.at) >= since);
      body = '<p class="muted">Looking for 2–3 options and checking their sources…</p>' +
        (steps.length ? `<ul class="plain">${steps.map((st) =>
          `<li class="caption">${esc(clockTime(st.at))} · ${esc(st.who)} · ${esc(st.text)}</li>`).join("")}</ul>` : "");
    } else if (s.status === "failed") {
      body = `<p class="field-error">The search failed: ${esc(s.error)}</p>`;
    } else if (s.picked) {
      const picked = s.options.find((o) => o.id === s.picked);
      body = `<p>${esc(picked ? picked.name : "Your pick")} is now in your plan` +
        (forItem ? ` instead of ${esc(forItem.name)}, which you can restore below` : "") + ".</p>";
    } else {
      const shown = s.options.filter((o) => o.status !== "rejected");
      const hidden = s.options.length - shown.length;
      const hiddenNote = hidden
        ? `<p class="caption">${hidden} more hidden because ${hidden === 1 ? "it" : "they"} failed a check.</p>` : "";
      body = shown.length
        ? `<p class="caption">Each option went through the same checks as your list. Pick one to ` +
          `${s.kind === "swap" ? "swap it in" : `add it to day ${s.day}`}.</p>` +
          `<div class="option-grid">${shown.map((o) => optionCard(o, s)).join("")}</div>${hiddenNote}`
        : '<p class="muted">Nothing found that passes the checks, and we never invent one.' +
          `${s.kind === "quick" ? " Try other words or another day." : ""}</p>${hiddenNote}`;
    }
    panel.innerHTML = `
      <div class="search-head">
        <h2 class="h3" id="search-title">${esc(title)}</h2>
        <button type="button" class="btn btn-text btn-sm" data-search="close">Close</button>
      </div>
      ${body}`;
    panel.hidden = false;
  }

  function renderQuick() {
    const open = ["ready", "done"].includes(trip.status);
    quickCard.hidden = !open;
    if (!open) return;
    quickGo.disabled = searching();
    quickGo.title = searching() ? "A search is running: wait for its options" : "";
    if (!chatLog.childElementCount && chat.length) renderChat();
  }

  function quickFieldError(message) {
    quickError.textContent = message ? message.charAt(0).toUpperCase() + message.slice(1) : "";
    quickError.hidden = !message;
    quickRequest.setAttribute("aria-invalid", message ? "true" : "false");
  }

  async function startSearch(path, body, onError) {
    if (busy) return;
    busy = true;
    showError("");
    quickFieldError("");
    try {
      trip = await TP.api.post(TP.tripPath(tripId, path), body);
      dismissed = null;
      render();
      panel.scrollIntoView({ block: "nearest" });
      panel.focus({ preventScroll: true });
      if (searching()) pollSearch();
    } catch (error) {
      onError(error.message);
    } finally {
      busy = false;
    }
  }

  async function pick(optionId) {
    if (busy) return;
    busy = true;
    showError("");
    try {
      trip = await TP.api.post(TP.tripPath(tripId, "/options/" + encodeURIComponent(optionId)));
      render();
      panel.focus({ preventScroll: true });
    } catch (error) {
      showError(error.message);
    } finally {
      busy = false;
    }
  }

  // ---- actions ----
  // Reloads the trip after the server said this page's state was old (409); true when the reload worked.
  async function resync() {
    try {
      trip = await TP.api.get(TP.tripPath(tripId));
      render();
      return true;
    } catch {
      return false;
    }
  }

  // Back/Forward can show the page as it was (Chrome's back-forward cache): fetch the trip again.
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && tripId) load();
  });

  async function change(expId, payload, focusAction) {
    if (busy) return;
    busy = true;
    showError("");
    try {
      trip = await TP.api.post(TP.tripPath(tripId, `/experiences/${encodeURIComponent(expId)}`), payload);
      editing = null;
      render();
      const name = nameOf(expId);
      if (quiet) return;
      if (payload.status === "removed") say("bot", `Removed ${name}. Budget: ${budgetLine()}. You can restore it any time.`);
      else if (payload.status === "kept") say("bot", `${name} is back in your plan. Budget: ${budgetLine()}.`);
      else if (payload.start) say("bot", `Moved ${name} to day ${payload.day} at ${payload.start}.`);
      // Keep keyboard focus on the same experience after it moves.
      const target = focusAction && document.querySelector(`[data-id="${CSS.escape(expId)}"] [data-action="${focusAction}"]`);
      if (target) target.focus();
    } catch (error) {
      if (error.status === 409) await resync();     // the list changed elsewhere: show it as it is now
      showError(error.message);
    } finally {
      busy = false;
    }
  }

  document.querySelector(".with-aside .main").addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button || !trip) return;
    const card = button.closest("[data-id]");
    const id = card.dataset.id;
    const action = button.dataset.action;
    if (action === "remove") change(id, { status: "removed" }, "restore");
    if (action === "restore") change(id, { status: "kept" }, "remove");
    if (action === "swap") {
      const block = swapBlock();
      if (block) showError(block);
      else {
        say("bot", `Looking for 2–3 checked alternatives to ${nameOf(id)}…`);
        startSearch("/swap/" + encodeURIComponent(id), undefined, showError);
      }
    }
    if (action === "edit-time") {
      editing = id;
      render();
      const select = document.querySelector(`[data-id="${CSS.escape(id)}"] [data-edit="day"]`);
      if (select) select.focus();
    }
    if (action === "cancel-time") {
      editing = null;
      render();
    }
    if (action === "save-time") {
      const day = Number(card.querySelector('[data-edit="day"]').value);
      const start = card.querySelector('[data-edit="start"]').value;
      if (!start) {
        showError("Pick a start time.");
        return;
      }
      change(id, { day, start }, "edit-time");
    }
  });

  panel.addEventListener("click", (event) => {
    if (!trip) return;
    if (event.target.closest('[data-search="close"]')) {
      dismissed = trip.search.started;
      renderSearch();
      return;
    }
    const option = event.target.closest("[data-pick]");
    if (option) pick(option.dataset.pick);
  });

  quickForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!trip) return;
    const text = quickRequest.value.trim();
    // Answer to "Which day?": just a number or "day 2".
    const dayOnly = text.match(/^(?:day\s*)?(\d{1,2})$/i);
    if (pending && dayOnly) {
      say("you", text);
      quickRequest.value = "";
      search(pending, Number(dayOnly[1]));
      return;
    }
    if (text.length < 3) {
      quickFieldError("tell me what you are looking for (at least 3 characters).");
      quickRequest.focus();
      return;
    }
    const meant = understand(text);
    if (meant.reply) {
      quickFieldError("");
      say("you", text);
      quickRequest.value = "";
      replyTo(meant.reply);
      return;
    }
    if (meant.request.length < 3) {
      quickFieldError("tell me what you are looking for, not only the day.");
      return;
    }
    quickFieldError("");
    say("you", text);
    quickRequest.value = "";
    if (meant.day === null) {
      pending = meant.request;
      say("bot", `Which day would you like “${meant.request}” on? Write a number from 1 to ${tripDayCount()}.`);
      return;
    }
    search(meant.request, meant.day);
  });

  function search(request, day) {
    pending = null;
    if (day < 1 || day > tripDayCount()) {
      pending = request;
      say("bot", `Your trip has ${tripDayCount()} days: which one, from 1 to ${tripDayCount()}?`);
      return;
    }
    if (searching()) {
      say("bot", "A search is already running: wait for its options, then ask again.");
      return;
    }
    const meant = { request, day };
    say("bot", `Searching the sources for “${meant.request}” on day ${meant.day} (${dayDate(meant.day)}) and checking ` +
      "prices, opening hours and dates. This takes a moment…");
    startSearch("/quick", { request: meant.request, day: meant.day }, (message) => {
      say("bot", `I couldn't start that search: ${message}`);
    });
  }

  // "More ideas" opens the Trip assistant, which asks what to add and runs a checked search for it.
  document.getElementById("more-ideas").addEventListener("click", () => {
    if (!trip || !["ready", "done"].includes(trip.status)) return;
    say("you", "More ideas");
    replyTo("add");
    quickCard.scrollIntoView({ block: "center", behavior: "smooth" });
    quickRequest.focus({ preventScroll: true });
  });

  chatLog.addEventListener("click", (event) => {
    if (!event.target.closest('[data-chat="show"]')) return;
    dismissed = null;
    renderSearch();
    panel.scrollIntoView({ block: "start", behavior: "smooth" });
    panel.focus({ preventScroll: true });
  });

  fitBtn.addEventListener("click", async () => {
    if (busy) return;
    showError("");
    let proposal;
    try {
      proposal = await TP.api.post(TP.tripPath(tripId, "/fit-budget"));
    } catch (error) {
      showError(error.message);
      return;
    }
    if (!proposal.remove.length) {
      showError("You are already within your budget.");
      return;
    }
    const lines = proposal.remove.map((r) => `• ${r.name} (${money(r.cost_eur)})`).join("\n");
    const ok = window.confirm(
      `To fit your budget, remove:\n${lines}\n\nNew total: ${money(proposal.used_after)} of ${money(proposal.budget)}.`);
    if (!ok) {
      say("bot", "OK, nothing removed. You can also Remove or Swap items yourself.");
      return;
    }
    quiet = true;
    try {
      for (const r of proposal.remove) {
        await change(r.id, { status: "removed" });
      }
    } finally {
      quiet = false;
    }
    say("bot", `Removed ${proposal.remove.map((r) => r.name).join(", ")}. Budget: ${budgetLine()}. ` +
      "You can restore any of them below your list.");
  });

  buildBtn.addEventListener("click", async () => {
    if (buildBtn.disabled || busy) return;
    if (trip.status === "done") {
      window.location.href = `brochure.html?trip=${encodeURIComponent(tripId)}`;
      return;
    }
    busy = true;
    showError("");
    const label = buildBtn.textContent;
    buildBtn.textContent = "Building your brochure and map…";   // the map can take some seconds
    buildBtn.setAttribute("aria-busy", "true");
    try {
      await TP.api.post(TP.tripPath(tripId, "/brochure"));
      window.location.href = `brochure.html?trip=${encodeURIComponent(tripId)}`;
    } catch (error) {
      buildBtn.textContent = label;
      // 409: this page showed an old state (the brochure was built in another tab, or Back showed a saved copy).
      if (error.status === 409 && await resync() && trip.status === "done") {
        window.location.href = `brochure.html?trip=${encodeURIComponent(tripId)}`;
        return;
      }
      showError(error.message);
    } finally {
      busy = false;
      buildBtn.removeAttribute("aria-busy");
    }
  });

  if (!tripId) {
    document.getElementById("subtitle").textContent = "";
    statusCard.innerHTML = '<h2>No trip yet</h2><p class="muted">Answer seven quick questions and we\'ll find experiences for you. <a href="plan.html">Plan my trip</a>.</p>';
    statusCard.hidden = false;
  } else {
    loadChat();
    load();
  }
})();
