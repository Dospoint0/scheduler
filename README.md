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

## Landing background

Replace `src/assets/photos/background.jpg` and rebuild to change the landing photo. As the creation form approaches, a grid of growing dots reveals a blurred version of the photo. With reduced motion enabled, the blur appears without the growing-dot animation and the lettering shows its final spelling.

## Meeting ink

Move the pointer to paint the shared meeting background. On touch screens, tap the background to leave ink. With the canvas focused, use the arrow keys and Space. The **Ink** menu in the lower-right corner can switch to **Watch only** or **Hide all ink**. The live leaderboard estimates how much of the screen each participant owns. Newer ink covers earlier marks, and the meeting keeps a rolling history of recent paint. Turn off **Ink minigame** when creating an event to disable it for everyone in that room.

Publish the updated SpacetimeDB module before deploying the frontend so meeting boards can subscribe to the ink table.

## Reporting bugs

Choose **Report a bug** or press **Ctrl+Shift+.** (**⌘+Shift+.** on Mac).
Describe how to reproduce the problem and optionally select a category. Review the logs before sending.
The app keeps up to 40 events in this tab, including connection or load failures and selected actions.
The preview adds the UTC time, browser version and viewport size. Reloading clears the history and draft.

**Send report** emails the developer privately through the site's Cloudflare Worker and Resend.
The description goes through as typed, so omit private details. Uncheck **Include recent logs**
to leave diagnostics out of all three actions. **Copy** and **Download** work locally without sending.
Email is available on the published site once the Worker is configured.
