// Trip timeline: shown under the header of the questionnaire, the experience list and the brochure. Planning is a loop,
// not a one-shot form, so the 7 questions are listed and any one already reached can be clicked to go back and change
// it. It only reads what the tab already knows: the answers kept by plan.js and the trip id kept by api.js.
// On the questionnaire a click on a question switches step in place (plan.js registers TP.journey.onStep).

(function () {
  const QUESTIONS = ["Destination", "Dates", "Group", "Age", "Interests", "Budget", "Anything else"];
  const ANSWERS_KEY = "tp.answers";
  const nav = document.getElementById("journey");
  if (!nav) return;

  const page = /brochure/.test(location.pathname) ? "brochure"
    : /experiences/.test(location.pathname) ? "experiences" : "plan";
  let current = page === "plan" ? 1 : 0;     // 0: not on a question (list or brochure)
  let onStep = null;

  function answers() {
    try { return JSON.parse(sessionStorage.getItem(ANSWERS_KEY) || "{}"); } catch { return {}; }
  }

  // Same rules as the questionnaire's Next button (plan.js VALID); step 7 is optional.
  function answered(n, a) {
    switch (n) {
      case 1: return Boolean(a.destination && a.destination.trim());
      case 2: return Boolean(a.startDate && a.endDate && a.endDate >= a.startDate);
      case 3: return Boolean(a.groupType) && Number(a.groupSize) >= 1;
      case 4: return Boolean(a.ageRange);
      case 5: return Array.isArray(a.interests) && a.interests.length > 0;
      case 6: return Number(a.budgetAmount) > 0;
      default: return true;
    }
  }

  function steps() {
    const a = answers();
    const trip = TP.tripId();
    let open = true;                          // a question can be opened once every question before it is answered
    const list = QUESTIONS.map((name, i) => {
      const n = i + 1;
      // On the list and the brochure a trip exists, so its answers were all given: every question can be reopened.
      const reachable = page !== "plan" || open;
      // Step 7 is optional, so it counts as done once a trip was searched for.
      const done = n < 7 ? answered(n, a) : page !== "plan" || Boolean(trip);
      open = open && answered(n, a);
      return { n, name, href: `plan.html?step=${n}`, reachable, done, why: "Answer the questions before this one first" };
    });
    return list;
  }

  const CHECK = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5l3 3 6-7"/></svg>';

  function item(s) {
    const isCurrent = s.n === current;
    const cls = ["journey-step", isCurrent ? "is-current" : "", s.done && !isCurrent ? "is-done" : "",
      s.reachable ? "" : "is-locked"].filter(Boolean).join(" ");
    const dot = `<span class="journey-dot">${s.done && !isCurrent ? CHECK : s.n <= 7 ? s.n : ""}</span>`;
    const label = `<span class="journey-label">${s.name}</span>`;
    if (!s.reachable) {
      return `<li><span class="${cls}" aria-disabled="true" title="${s.why}">${dot}${label}</span></li>`;
    }
    return `<li><a class="${cls}" href="${s.href}" data-step="${s.n}"${isCurrent ? ' aria-current="step"' : ""}>${dot}${label}</a></li>`;
  }

  function render() {
    const all = steps();
    nav.innerHTML = `
      <div class="container">
        <div class="journey-track">
          <div class="journey-group">
            <p class="journey-group-label">Your answers</p>
            <ol class="journey-list">${all.map(item).join("")}</ol>
          </div>
        </div>
      </div>`;
    // On a narrow screen the track scrolls sideways: bring the current step into view without moving the page.
    const track = nav.querySelector(".journey-track");
    const here = nav.querySelector(".is-current");
    if (here && track.scrollWidth > track.clientWidth) {
      track.scrollLeft = here.offsetLeft - track.offsetLeft - (track.clientWidth - here.offsetWidth) / 2;
    }
  }

  nav.addEventListener("click", (event) => {
    const link = event.target.closest("a[data-step]");
    if (!link) return;
    const n = Number(link.dataset.step);
    if (page === "plan" && n <= 7 && onStep) {
      event.preventDefault();
      onStep(n);
    }
  });

  window.TP = window.TP || {};
  window.TP.journey = {
    setCurrent(n) { current = n; render(); },
    onStep(fn) { onStep = fn; },
    refresh: render
  };
  render();
})();
