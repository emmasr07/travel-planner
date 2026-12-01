# Professor's feedback (1 Dec): planning is a loop, not a one-shot form. Every trip page shows a timeline of all the
# 7 questions that the user can click to go back and change, and the experience list has a "Trip assistant" chat that
# reuses the checked actions (quick search, fit budget, brochure) from plain text, with no extra buttons.
# The chat never writes a fact or a price: it only routes the user's words to an API call that checks its sources.
from pathlib import Path

import pytest

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
TRIP_PAGES = ["plan.html", "experiences.html", "brochure.html"]


def read(name):
    return (FRONTEND / name).read_text()


@pytest.mark.parametrize("page", TRIP_PAGES)
def test_every_trip_page_shows_the_timeline(page):
    html = read(page)
    assert 'id="journey"' in html
    assert '<script src="js/journey.js" defer></script>' in html
    # journey.js uses TP.tripId from api.js, and the page script uses TP.journey: api.js, journey.js, page script.
    assert html.index("js/api.js") < html.index("js/journey.js") < html.index(f"js/{page.replace('.html', '.js')}")


def test_the_timeline_lists_the_seven_questions():
    js = read("js/journey.js")
    names = ["Destination", "Dates", "Group", "Age", "Interests", "Budget", "Anything else"]
    positions = [js.index(f'"{n}"') for n in names]
    assert positions == sorted(positions)
    assert "plan.html?step=" in js           # a question opens on its own step from any page


def test_the_questionnaire_opens_on_the_step_in_the_address_and_follows_the_timeline():
    js = read("js/plan.js")
    assert 'get("step")' in js
    assert "TP.journey" in js


def test_the_list_page_has_a_trip_assistant_chat():
    html = read("experiences.html")
    assert 'id="quick-search"' in html                     # the chat replaces the last-minute box, same place
    for element in ('id="chat-log"', 'id="chat-form"', 'id="chat-input"'):
        assert element in html
    assert 'id="chat-replies"' not in html and 'id="quick-day"' not in html   # just the conversation and a box
    assert 'aria-live="polite"' in html[html.index('id="chat-log"') - 200:html.index('id="chat-log"') + 200]


def test_the_chat_only_uses_checked_actions():
    js = read("js/experiences.js")
    # Free text becomes a quick search (sources + checks); plain phrases reuse fit-budget, swap, answers, brochure.
    assert 'startSearch("/quick"' in js
    for reply in ('"cheaper"', '"swap"', '"answers"', '"brochure"'):
        assert reply in js
    # The conversation survives going back and forth: kept per trip for this tab.
    assert "tp.chat." in js


def test_more_ideas_opens_the_trip_assistant():
    html = read("experiences.html")
    button = html[html.index('class="btn btn-secondary btn-accent btn-block more-ideas"'):][:200]
    assert 'aria-disabled="true"' not in button and 'id="more-ideas"' in button
    assert 'getElementById("more-ideas")' in read("js/experiences.js")


def test_the_list_page_reloads_an_old_state_instead_of_failing():
    js = read("js/experiences.js")
    assert '"pageshow"' in js and "event.persisted" in js       # Back shows a saved copy: fetch the trip again
    assert "error.status === 409" in js and "resync()" in js     # the server says the page is out of date


def test_brochure_has_no_placeholder_cover_photo():
    # No source gives a photo of the whole trip: the brochure shows none rather than a grey "Cover photo" box.
    html = read("brochure.html")
    assert "Cover photo" not in html and 'class="cover"' not in html
