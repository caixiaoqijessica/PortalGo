# PortalGo user guide

PortalGo turns a travel video into a list of the places it mentions, so you can put them on a map instead of
pausing the video to write them down.

## In 30 seconds

1. Copy the link of a **TikTok**, **Instagram Reel** or **YouTube Short** that recommends places.
2. Paste it into PortalGo (and give your email if asked: it's free).
3. Wait about a minute. You'll see progress as it reads the video, finds the places and looks them up.
4. Check the list and the map. Fix anything wrong, then save it to Google Maps.

## What it can and can't do

**It reads:** the caption, hashtags and any text shown on screen in the video (and subtitles when the platform
gives them to us). It looks each place up on a map and adds photos, hours and ratings where Google has them.

**It does not:** listen to what the person says, recognise places from how they look, or guess. If a place
isn't *written* in the caption or on screen, we won't find it, and we'd rather miss a place than invent one.

| Works well | Works badly |
| --- | --- |
| "5 hidden bars in Tokyo: 1. Bar Trench, 2. …" | A video that only says "this place was incredible!" |
| Names in the caption or as on-screen text | Names that are only spoken |
| Captions in other languages (usually) | Private or deleted videos |

## Saving your list

On the result page you can:
- **Copy Google Maps Search Links**, one per place, to paste into notes or a chat.
- **Download KML + import to My Maps**: downloads a map file, then import it into Google My Maps
  (*My Maps → Create new map → Import*). It appears in Google Maps under *Saved → Maps*.
- **Copy Share Link**, so someone else, or you on another device, can open the same list.

## An account (optional)

You never need an account. If you create one (**Sign in** at the top right), your lists are saved to it
automatically and follow you to your other devices, and you can use PortalGo without typing your email each
time.

- **Sign in with** Google, Apple, a link we email you (no password), or an email and password. A new password
  account must verify its email address first: open the link we send, then sign in again.
- **My lists** (from the account menu) shows your saved lists. Lists made in this browser before you signed in
  can be added with one click. A list only joins your account if it is still available on our servers; shared
  lists expire after 30 days, so add them soon.
- An account holds up to **100** lists. Remove some to make room.
- **Sign out** signs you out on this browser. **Sign out of all devices** signs you out everywhere.

## If something is wrong

Every result has three ways to tell us, and we read all of them:

- **Wrong place?** on a place's photo, if a place is wrong or doesn't belong.
- **Was this list accurate?** Yes / Not really, at the bottom of the list.
- **Suggest an improvement**, for anything else.

You don't need an account and you won't hear back by default, but each report goes into the list of things
we fix, and the places people flag most are looked at first.

## Messages you may see

When something goes wrong, the message ends with a short **reference**, like `(Reference: 1a2b3c4d)`. It lets us
find exactly what happened without asking you anything, so please include it if you contact us.

| Message | What it means | What to do |
| --- | --- | --- |
| We couldn't read enough text from this video (no caption or on-screen text) | The video has nothing for us to read | Try a video that names its places in the caption or on screen |
| We couldn't find any place names in this video | There was text, but no named venues | Same: look for a list-style video |
| You've reached today's limit for free lists | Free use is limited to keep the service running | Come back tomorrow |
| You're going a bit fast | Too many requests in a short time | Wait a few minutes |
| PortalGo has reached its daily capacity | Everyone together used today's allowance | Try again tomorrow |
| PortalGo is paused for maintenance | We switched it off on purpose | Try again soon |
| We're getting a lot of requests right now | Our AI provider is busy | Try again in a few minutes |
| Our AI service had a problem reading this video / We couldn't understand the AI's answer | A temporary fault on our side | Try again in a minute; if the same video fails twice, let us know |
| This video took too long to process | The video was slow to fetch or read | Try again; a shorter video helps |
| Something went wrong on our side | Our bug | Try again in a minute, then report it |

If a place has no photo, hours or rating, Google didn't have them or a lookup failed; the place itself is
still on the list.

## Your data

- **Email:** stored in our database. It is used to apply the daily limit and to count how many people use
  PortalGo.
- **Account:** if you sign in, we keep your verified email, how you sign in (Google, Apple, link or password;
  we never see a Google or Apple password, and a password for email sign-in is held by our sign-in provider,
  Firebase Authentication, not by us), and a private copy of each list you save. From **My lists** you can
  **download all of it** as one file and **delete your account**, which removes your saved lists, your account
  record and your email address, and signs you out everywhere. Usage counters use a one-way hash of your email and
  expire after 48 hours, so deleting your account does not reset a daily limit. A link you already shared keeps
  working until it expires.
- **Videos:** we keep the link you submitted and what we found in it, to fix problems and to make the same
  video faster next time. Don't submit links you'd want to keep private.
- **Usage:** we count visits and key steps (for example "list created") with Google Analytics. No emails or
  video links are sent to it.
- **Logs:** each request is logged so we can fix problems. In the log your email appears only as a one-way
  hash, and your IP address is stored only as a hash. Log rows are kept for about 90 days.

## Getting help

- Use the buttons on the result page (above): the fastest way, and they tell us which video it was.
- Report a bug or ask for a feature: [open an issue](https://github.com/caixiaoqijessica/PortalGo/issues/new/choose).
- If you were invited by a person, reply to them directly.

When you report a problem, include the **reference** from the error message if there was one. If there wasn't,
tell us the video link and roughly **when** it happened. Either is enough for us to find the exact run.

*PortalGo is in early testing, so expect rough edges, and thank you for helping make it better.*
