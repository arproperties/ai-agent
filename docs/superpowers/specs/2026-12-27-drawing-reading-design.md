# Reading floor plans for what is on them

## Why
Francis asked whether a floor plan PDF can tell Reem how many blocks and materials each floor needs,
and more than blockwork. A plan's labels (room names, sizes, door tags) are tiny and drawn as lines,
not text, so the PDF's text layer has almost none of them, and a picture of the whole sheet is too
small to read them. Zoomed in, they are clear.

## Decided (Francis, 2026-12-27)
- Build it, in both places: a building project's own chat (its page under Projects) and Mini apps.
- Nothing else in Projects or Mini apps changes.
- Tested first on the JVC School ground floor plan (ARCH_A102): rooms and their written sizes read
  well; 17 bus bays right; doors ~70, WCs 15. About $0.30 and under a minute a floor.

## How it works
- `server/drawingRead.js`: each page is first looked at whole (is it a floor plan? title, floor,
  scale, numbers written as text). A plan is cut into pieces of about 440 points with a 48-point
  overlap, each rendered at ~1.15 megapixels (MuPDF) and read by Sonnet 5.5 for rooms (name, the
  two sizes written in it), doors, windows, WCs, basins, urinals, showers, sinks, stairs, lifts,
  parking. Each item comes with where it sits in the piece; it is kept only from the piece whose
  core holds it, and items of the same kind seen from neighbouring pieces close together are one
  (a staircase cut by a piece's edge). Empty paper is not sent.
- Plain code adds up: rooms grouped by name with each size and the area, doors and windows by tag,
  fixture counts, all floors. The model never does sums.
- `server/drawingReadings.js`: runs in the background, one reading at a time; the result is put in
  the chat it was asked in as Reem's message (a project chat's `messages`, or the mini app chat's
  `mini_app_talk`) and the phone buzzes. Being in the chat, later questions see it. The same file
  (same path) read before is given at once, at no cost. Limit $5 a reading; up to 8 floor plans
  out of the first 60 pages. A reading cut off by a restart is read again.
- Projects: tools `read_drawing` and `drawing_readings`, only in a project's own chat. Files: sent
  in that chat or on the project's page by anyone, the person's own, or (the master) anyone's inside
  the company; never an outside person's.
- Mini apps: action `read_drawing` with a file sent now or before in the app; finished readings are
  shown to the model in that app's chats, so it can answer and add entries from them when asked.

## Not done
- Furniture counts, door and window schedules from other sheets, blocks per floor worked out by
  code. Counts of small symbols vary a little between readings: the report says to check.
