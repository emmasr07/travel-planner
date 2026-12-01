// Questionnaire: shows one step at a time (or the one in ?step=N, or the one clicked on the timeline), keeps answers in sessionStorage, and only enables Next when the step is answered.
// "Find experiences" sends the answers to POST /api/trips and opens the experience list for the new trip.
// Agents mode: the last step asks once for the access code (kept for this tab by api.js, never in the answers); without
// a right code (403) or over today's limit (429) the page offers a demo trip instead (POST /api/trips?mode=demo).

(function () {
  const STORAGE_KEY = "tp.answers";
  const GROUP_LABELS = { solo: "Solo", couple: "Couple", friends: "Friends", family: "Family" };
  const INTEREST_LABELS = {
    culture: "Culture", food: "Food", nature: "Nature", nightlife: "Nightlife",
    relax: "Relax", adventure: "Adventure", shopping: "Shopping"
  };
  const PACE_LABELS = { 1: "Very chill", 2: "Chill", 3: "Balanced", 4: "Busy", 5: "Packed" };
  const NUMBER_FIELDS = ["groupSize", "budgetAmount", "pace"];

  const DEFAULTS = {
    destination: "", startDate: "", endDate: "",
    groupType: "", groupSize: null, ageRange: "",
    interests: [], budgetAmount: null, budgetPer: "person",
    pace: 3, notes: ""
  };

  const form = document.getElementById("questionnaire");
  const steps = [...form.querySelectorAll(".step")];
  const backBtn = document.getElementById("back");
  const nextBtn = document.getElementById("next");
  const stepLabel = document.getElementById("step-label");
  const progressFill = document.getElementById("progress-fill");
  const summary = document.getElementById("summary");
  const summaryText = document.getElementById("summary-text");
  const dateError = document.getElementById("date-error");
  const submitError = document.getElementById("submit-error");
  const accessField = document.getElementById("access-field");
  const accessInput = document.getElementById("access-code");
  const demoOffer = document.getElementById("demo-offer");
  const demoCities = document.getElementById("demo-cities");
  const destinationLead = document.getElementById("destination-lead");
  // Which step to reopen when the server says a field is wrong.
  const FIELD_STEPS = {
    destination: 1, start_date: 2, end_date: 2, group_type: 3, group_size: 3, age_range: 4,
    interests: 5, budget: 6, pace: 7, notes: 7
  };

  let answers = load();
  let current = 1;
  let cities = "";           // the demo's sample cities, from /api/config
  let demoChosen = false;    // the visitor took the demo offer: this page now plans demo trips

  function load() {
    try {
      return { ...DEFAULTS, ...JSON.parse(sessionStorage.getItem(STORAGE_KEY) || "{}") };
    } catch {
      return { ...DEFAULTS };
    }
  }

  function save() {
    try { sessionStorage.setItem(STORAGE_KEY, JSON.stringify(answers)); } catch { /* storage blocked: answers live for this page only */ }
  }

  function datesInOrder() {
    return answers.startDate && answers.endDate && answers.endDate >= answers.startDate;
  }

  // Required checks per step (step 7 is optional).
  const VALID = {
    1: () => answers.destination.trim().length > 0,
    2: () => Boolean(datesInOrder()),
    3: () => Boolean(answers.groupType) && Number.isInteger(answers.groupSize) && answers.groupSize >= 1,
    4: () => Boolean(answers.ageRange),
    5: () => answers.interests.length > 0,
    6: () => Number(answers.budgetAmount) > 0 && Boolean(answers.budgetPer),
    7: () => true
  };

  function shortDateRange(start, end) {
    const parse = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
    const a = parse(start), b = parse(end);
    const fmt = (d, opts) => new Intl.DateTimeFormat("en-GB", { ...opts, timeZone: "UTC" }).format(d);
    if (start === end) return fmt(a, { day: "numeric", month: "short" });            // a one-day trip: "4 Dec"
    if (a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth()) {
      return `${fmt(a, { day: "numeric" })}–${fmt(b, { day: "numeric", month: "short" })}`;
    }
    return `${fmt(a, { day: "numeric", month: "short" })} – ${fmt(b, { day: "numeric", month: "short" })}`;
  }

  // "Your trip so far": answers from the steps before the current one.
  function summaryParts(beforeStep) {
    const parts = [];
    if (beforeStep > 1 && answers.destination.trim()) parts.push(answers.destination.trim());
    if (beforeStep > 2 && datesInOrder()) parts.push(shortDateRange(answers.startDate, answers.endDate));
    if (beforeStep > 3 && answers.groupType) {
      parts.push(answers.groupType === "solo" ? "Solo" : `${GROUP_LABELS[answers.groupType]} (${answers.groupSize})`);
    }
    if (beforeStep > 4 && answers.ageRange) parts.push(answers.ageRange);
    if (beforeStep > 5 && answers.interests.length) {
      parts.push(Object.keys(INTEREST_LABELS).filter((i) => answers.interests.includes(i)).map((i) => INTEREST_LABELS[i]).join(", "));
    }
    if (beforeStep > 6 && answers.budgetAmount) {
      const amount = new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR", minimumFractionDigits: 2,
        maximumFractionDigits: 2 }).format(Number(answers.budgetAmount));
      parts.push(`${amount} ${answers.budgetPer === "total" ? "total" : "per person"}`);
    }
    return parts;
  }

  function stepName(n) {
    return steps[n - 1].dataset.name;
  }

  function refresh() {
    const valid = VALID[current]();
    nextBtn.disabled = !valid;
    dateError.hidden = !(current === 2 && answers.startDate && answers.endDate && !datesInOrder());

    const parts = summaryParts(current);
    summary.hidden = parts.length === 0;
    summaryText.textContent = parts.join(" · ");
    if (TP.journey) TP.journey.refresh();   // ticks on the timeline follow the answers
  }

  function showStep(n, moveFocus) {
    current = n;
    steps.forEach((s) => { s.hidden = Number(s.dataset.step) !== n; });
    stepLabel.textContent = `Step ${n} of ${steps.length} · ${stepName(n)}`;
    if (progressFill) progressFill.style.width = `${(n / steps.length) * 100}%`;
    if (TP.journey) TP.journey.setCurrent(n);
    nextBtn.textContent = n === steps.length ? "Find experiences" : `Next: ${stepName(n + 1).toLowerCase()}`;
    refresh();
    if (moveFocus) steps[n - 1].querySelector("h1").focus();
  }

  // Put stored answers back into the inputs and chips.
  function fillInputs() {
    form.querySelectorAll("[data-field]").forEach((el) => {
      const field = el.dataset.field;
      const value = answers[field];
      if (el.classList.contains("chips")) {
        el.querySelectorAll(".chip").forEach((chip) => {
          const on = Array.isArray(value) ? value.includes(chip.dataset.value) : value === chip.dataset.value;
          chip.classList.toggle("is-on", on);
          chip.setAttribute("aria-pressed", String(on));
        });
      } else if (value !== null && value !== undefined) {
        el.value = value;
      }
    });
    syncPaceLabel();
    syncDateMin();
  }

  function syncPaceLabel() {
    const pace = form.querySelector('[data-field="pace"]');
    pace.setAttribute("aria-valuetext", PACE_LABELS[pace.value] || "");
  }

  function syncDateMin() {
    form.querySelector('[data-field="endDate"]').min = answers.startDate || "";
  }

  // Chips: "single" groups hold one value, "multi" groups toggle each chip on and off.
  form.querySelectorAll(".chips").forEach((group) => {
    group.addEventListener("click", (event) => {
      const chip = event.target.closest(".chip");
      if (!chip) return;
      const field = group.dataset.field;
      const value = chip.dataset.value;
      showSubmitError("");

      if (group.dataset.mode === "multi") {
        const set = new Set(answers[field]);
        set.has(value) ? set.delete(value) : set.add(value);
        answers[field] = [...set];
      } else {
        answers[field] = value;
        if (field === "groupType" && (value === "solo" || value === "couple")) {
          answers.groupSize = value === "solo" ? 1 : 2;
        }
      }
      save();
      fillInputs();
      refresh();
    });
  });

  // The answers as the API's profile (docs/data-model.md): the pace slider becomes chill / balanced / packed and
  // the age range uses a plain hyphen. The budget is always in euros.
  function toProfile(a) {
    const pace = Number(a.pace) <= 2 ? "chill" : Number(a.pace) >= 4 ? "packed" : "balanced";
    return {
      destination: a.destination.trim(),
      start_date: a.startDate,
      end_date: a.endDate,
      group_type: a.groupType,
      group_size: a.groupSize,
      age_range: a.ageRange.replace("–", "-"),
      interests: a.interests,
      budget: { amount: Number(a.budgetAmount), currency: "EUR", per: a.budgetPer === "total" ? "total" : "person" },
      pace,
      notes: (a.notes || "").trim()
    };
  }

  function showSubmitError(message) {
    submitError.textContent = message;
    submitError.hidden = !message;
    if (!message) demoOffer.hidden = true;
  }

  async function findExperiences() {
    nextBtn.disabled = true;
    backBtn.disabled = true;      // going back re-enables Next: one trip per click
    nextBtn.textContent = "Finding experiences…";
    showSubmitError("");
    if (!demoChosen && !accessField.hidden) TP.setAccessCode(accessInput.value.trim());
    try {
      const path = demoChosen ? "/api/trips?mode=demo" : "/api/trips";
      const { id } = await TP.api.post(path, toProfile(answers));
      TP.rememberTrip(id);
      window.location.href = `experiences.html?trip=${encodeURIComponent(id)}`;
    } catch (error) {
      backBtn.disabled = false;
      if (error.status === 403) TP.setAccessCode("");      // a wrong code is not kept
      const step = error.field ? FIELD_STEPS[error.field.split(".")[0]] : null;
      if (step && step !== current) showStep(step, true);
      else showStep(current, false);
      showSubmitError(error.message.charAt(0).toUpperCase() + error.message.slice(1));
      demoOffer.hidden = demoChosen || !(error.status === 403 || error.status === 429);
    }
  }

  document.getElementById("try-demo").addEventListener("click", () => {
    demoChosen = true;
    accessField.hidden = true;
    if (cities) destinationLead.textContent = `Demo trip: we have sample data for ${cities}.`;
    findExperiences();
  });

  // Demo mode only has sample data for a few cities: say which on the first step. Agents mode: ask for the code.
  TP.api.get("/api/config").then((config) => {
    cities = config.demo_destinations.join(", ");
    if (config.mode === "demo" && config.demo_destinations.length) {
      destinationLead.textContent = `Demo mode: we have sample data for ${cities}.`;
    }
    if (config.mode === "agents") {
      accessField.hidden = false;
      accessInput.value = TP.accessCode();
      demoCities.textContent = cities ? `Sample data for ${cities}: no AI, not verified.` : "";
    }
  }).catch(() => { /* the default text stays */ });

  // Text, date, number, range and textarea inputs.
  form.addEventListener("input", (event) => {
    const el = event.target;
    const field = el.dataset && el.dataset.field;
    if (!field || el.classList.contains("chips")) return;
    showSubmitError("");
    if (NUMBER_FIELDS.includes(field)) {
      answers[field] = el.value === "" ? null : Number(el.value);
    } else {
      answers[field] = el.value;
    }
    if (field === "pace") syncPaceLabel();
    if (field === "startDate") syncDateMin();
    save();
    refresh();
  });

  // Next (button or Enter key).
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!VALID[current]()) return;
    if (current === steps.length) {
      save();
      findExperiences();
    } else {
      showStep(current + 1, true);
    }
  });

  backBtn.addEventListener("click", () => {
    if (current === 1) {
      window.location.href = "index.html";
    } else {
      showStep(current - 1, true);
    }
  });

  // The timeline (js/journey.js) and ?step=N in the address open a question directly: the one asked for, or the first
  // one still unanswered before it, so Next keeps its rules.
  function reachable(n) {
    for (let i = 1; i < n; i += 1) if (!VALID[i]()) return i;
    return n;
  }

  if (TP.journey) TP.journey.onStep((n) => showStep(reachable(n), true));

  const asked = Number(new URLSearchParams(window.location.search).get("step"));
  fillInputs();
  showStep(asked >= 1 && asked <= steps.length ? reachable(asked) : 1, false);
})();
