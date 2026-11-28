# Naif — Some Time Next Week?

A live availability board for small groups who keep failing to book the same slot: a weekly D&D session, a standing call, a rehearsal. Create an event, share the link, and everyone paints the times they are free on a Monday–Sunday grid.

No accounts, no sign-up. A session lives only while people are in it.

## Main features

- **Only the days you pick.** Choose the weekdays when you create the event; the board shows nothing else.
- **Everyone sees their own local time.** Votes are stored against the offset they were cast in and re-projected per viewer, so a 19:00 vote from Berlin shows as 18:00 in London.
- **Colour means consensus.** Red at nobody free, amber at half, green at everyone, with extra stops at 25 % and 75 %.
- **Who, not just how many.** Hover a block to list the people behind its colour — or, once most people are free, the few who are not. Names are friendly (`Brave Otter`), editable, and sync live; the organiser's menu lists everyone in the session.
- **Zoom in where it matters.** Click a block to answer; double-click or long-press to split it — 6 h → 2 × 3 h → 3 × 1 h → 2 × 30 min, or 4 h → 2 h → 1 h → 30 min on a narrow screen. Splits are yours alone.
- **Small live sessions.** Up to 12 people connected at once. The organiser can remove someone, which clears their answers. Five minutes after the last person leaves, the session and its votes are deleted.

## Running it

Needs Node 20.19+ and the [SpacetimeDB CLI](https://spacetimedb.com/install).

```bash
npm install --include=dev
npm run dev
```

Then open http://localhost:5173, create an event and share the link.

Configuring it, the file map and how the logic works: **[DEVELOPMENT.md](./DEVELOPMENT.md)**.

## Scroll background

Replace `src/assets/videos/herovideo.mp4` and rebuild to change the background. WebM, M4V, MOV, OGV and Ogg sources with the same basename are also supported when the browser can decode them. Scrolling the full page moves through the configured opening segment of the clip. Shorter clips use their full duration. With reduced motion enabled, the video stays on its opening frame and the lettering shows its final spelling.

Set `maxScrollSeconds` in `src/assets/videos/background.json` to change how many opening seconds scrolling uses. The same file holds the creator’s name, profile link and video link for the footer. Rebuild after editing. To view the production build locally, run `npm run preview` and open the printed `/scheduler/` URL. GitHub Pages updates when the repository’s deployment workflow runs.
