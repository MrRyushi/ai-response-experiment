# AI Response Study (Thesis Experiment)

A static web app (vanilla HTML/CSS/JS) that compares AI response styles in a chat-style interface and logs participant retry metrics to Google Sheets.

## Files

| File | Purpose |
|---|---|
| `index.html` | Page markup (chat UI, mode switcher, dialogs) |
| `styles.css` | Styling, light/dark theme, responsive layout |
| `app.js` | Logic: loads `responses.txt`, retry cycling, preference, webhook, backup log. **Webhook URL constant is at the top.** |
| `responses.txt` | The 8 pre-written responses (2 × 2 × 2 combinations) |
| `google-apps-script.js` | Reference `doPost(e)` script to paste into Google Apps Script |

All paths are relative (`./…`), so the folder deploys to Vercel as-is with no build step.

## Experimental design

| Code letter | Dimension | Levels |
|---|---|---|
| 1st | Structural organization | **P** = Paragraph-based, **L** = List-based |
| 2nd | Perceived length | **C** = Concise, **V** = Verbose |
| 3rd | Communication orientation | **T** = Task-oriented, **S** = Social-oriented |

For example, `L-V-S` = List-based, Verbose, Social-oriented.

Every response arrives at **Standard Time = 10 minutes per unit** and **Ideal Output = 48 units per worker per shift**. The allowance is treated as a fraction of total time: ST = NT ÷ (1 − 0.20) = 8 ÷ 0.8 = 10.

### Cycling logic

- **Single Response mode:** a random order of all 8 combinations is drawn per session. Each Retry shows the next one. When all 8 have been shown, a new random order is drawn and its first response is never the one just shown.
- **Paired Response mode:** all 28 unique pairs of *different* combinations are shuffled, with left/right position randomized. Each Retry shows the next pair, and the deck reshuffles without repeating the last pair.
- The last "I prefer this response" choice is the one recorded. Submit is enabled once a preference exists.

### Debug / researcher view

Open the site with `?debug=1` (e.g. `https://your-site.vercel.app/?debug=1`) to show each response's combination code on screen and expose `window.__experiment` in the console. Do **not** share this link with participants.

## Google Sheets setup

1. Create a Google Sheet, then go to **Extensions → Apps Script**.
2. Paste the whole contents of [`google-apps-script.js`](./google-apps-script.js) and save.
3. **Deploy → New deployment → Web app**, with *Execute as: Me* and *Who has access: Anyone*. Authorize it.
4. Copy the `/exec` URL into `app.js`:
   ```js
   const GOOGLE_SHEETS_WEBHOOK_URL = "https://script.google.com/macros/s/XXXX/exec";
   ```
5. Visiting the `/exec` URL should show "Webhook is live". A `Responses` tab with headers is created on the first submission.

The app sends the payload as a `text/plain` JSON body with `mode: "no-cors"`, because Apps Script does not send CORS headers. This means the browser cannot read Google's reply, so the "Submitted ✓" state confirms the request was delivered, not that a row was written. Check the sheet after a test run. If the network fails, participants see an error and can use **Download Backup Log (.txt)**.

### Payload schema

```json
{
  "timestamp": "2026-11-29T08:15:30.000Z",
  "participantId": "P-7K3Q",
  "singleRetries": 1,
  "doubleRetries": 2,
  "preferredCombo": "L-C-T",
  "preferredLabel": "List-based / Concise / Task-oriented",
  "sessionStartedAt": "2026-11-29T08:12:26.000Z",
  "durationSec": 184,
  "userAgent": "Mozilla/5.0 ..."
}
```

### Backup log format

```
User 1 Single Response: 1 Retry
User 1 Double Response: 2 Retries
User 1 Preferred Response: L-C-T (List-based / Concise / Task-oriented)

Timestamp: ...
Session Started: ...
Duration (sec): 184
Submitted to Google Sheets: Yes
```

## Run locally

```powershell
npx serve .
```

Then open the printed URL (usually http://localhost:3000). Opening `index.html` directly from disk will **not** work, because browsers block `fetch()` of local files.

## Deploy to Vercel

Import the folder or repository in Vercel with Framework Preset **Other**, no build command, and output directory `.` (the root). Or run `npx vercel` from this folder.
