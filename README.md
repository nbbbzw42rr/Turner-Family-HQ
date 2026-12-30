# TURNER HQ — version 0.1.0 starter project

A single-site family chore app with two roles:
- **Dad (admin):** manages family members, profile photos, chores, assignments and points.
- **Family member:** sees their own chores, marks them complete and sees their points.

This is a separate project. It does not use or modify any JAR Systems files, Workers, databases or repositories.

## Stack
- Cloudflare Worker API
- Cloudflare D1 database
- Cloudflare R2 for profile photos
- One responsive website in `public/`

## 1. Create a NEW GitHub repository
Suggested repository name: `turner-hq`
Upload the contents of this folder to the repository root. Do not put it inside a JAR repository.

## 2. Create Cloudflare resources
Create:
- A new D1 database named `turner-hq-db`
- A new R2 bucket named `turner-hq-photos`

In `wrangler.toml`, replace `REPLACE_WITH_D1_DATABASE_ID` with the D1 database ID.

## 3. Configure Worker
Install Wrangler locally, then from this folder:

```bash
npm install
npx wrangler d1 execute turner-hq-db --remote --file=schema.sql
npx wrangler secret put SETUP_KEY
npx wrangler deploy
```

When prompted for `SETUP_KEY`, choose a long, random secret. Keep it private.

The Worker also needs bindings named:
- `DB` — D1 database `turner-hq-db`
- `PHOTOS` — R2 bucket `turner-hq-photos`

The provided `wrangler.toml` defines these bindings; add the real D1 database ID first.

## 4. Create the household and Dad account
After deployment, send a POST request to:

`https://YOUR-WORKER.workers.dev/api/setup`

JSON body:

```json
{
  "setupKey": "YOUR_SETUP_KEY",
  "householdName": "The Turner Family",
  "dadName": "Dad",
  "username": "dad",
  "password": "CHOOSE_A_LONG_UNIQUE_PASSWORD"
}
```

This setup endpoint can only create the first household. It refuses to run again once setup is complete.

## 5. Connect the website to the Worker
Open `public/app.js` and replace `PASTE_YOUR_WORKER_URL_HERE` with your deployed Worker URL, with no trailing slash.

Deploy the `public` folder as a Cloudflare Pages site (or serve it from the same domain later).

## Current starter scope
Included:
- Dad/family-member login
- Role-specific dashboard
- Dad can add family members and chores
- Dad can allocate chores to a family member
- Family members can see their own chores and mark them complete
- Points are awarded once when a chore is completed
- Dad can approve completed chores
- Profile photo upload to R2

Not included yet:
- Password reset
- Recurring chore scheduler
- Reward shop / family challenges
- Multiple households
- Email invitations

## Security and testing
This is a starter draft, not a production-certified service. Before using it with real family accounts:
- Use HTTPS (Cloudflare Pages provides this).
- Keep `SETUP_KEY` private.
- Use unique passwords.
- Test Dad and family permissions with separate accounts.
- Test photo upload size/type limits.
- Add password reset and account recovery before relying on it long term.

## SOS button

**Deploy:** replace your files with these (including the new `push.js`, `sos-api.js` and the new files in `public/`), then run `npx wrangler deploy` or push to your connected repository. There are no new keys or database commands: the Worker creates what it needs the first time.

Open the site at the Worker address (`https://...workers.dev`), not a separate copy.

**Dad's phone**
1. iPhone only: in Safari, Share, then Add to Home Screen, and open the app from that icon.
2. Log in, tap **Turn on alerts on this phone**, allow notifications.
3. Tap **Send test alert**.
4. Save your mobile number and check the emergency number.
5. Logging out turns alerts off on that phone.

**Each child's phone**
1. Add the site to the Home Screen and log in once.
2. Tap **Check my location works** and allow location.
3. Do a practice SOS together (hold, then confirm).

**Limits:** this is not an emergency service. It needs a signal, and a silenced phone or Focus mode can hide the notification. "Sent" means the notification service accepted it; only "Dad has seen your SOS" confirms he has it. Teach children to call the emergency number first if they are in danger.
