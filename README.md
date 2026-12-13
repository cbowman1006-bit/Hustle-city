# Hustle City

A chore game: your chores are missions in an open city. Drive to a marker, prove the job with
before and after photos, earn cash, keep your streak, and spend it on real rewards.

## What's in it
- **Accounts**: email + password. Single plan (just me) or Family plan (parents, teens, kids, synced live).
  Kids under 13 get a username made by a parent. Teens and adults join a family with a 6-character code.
- **Jobs**: before/after photos with basic checks (fresh camera photo, photos must differ, minimum minutes between them).
  Parents approve kids' and members' jobs.
- **Pay rules** (parents can change them): on-time bonus for scheduled jobs, streak bonus,
  pay drops each day a job is late (down to a floor). The Dustpan Boss and his goons show up when jobs are overdue.
- **Stealing**: once a job has been overdue for a grace period, another family member can steal it and its pay.
- **Reward shop**: real cash, items or experiences that parents set up and approve. Saving goals.
- **School grades**: A/B/C bonuses plus an improvement bonus, with a photo of the grade.
- **How-to videos**: starter videos for every job; Family plan can link or upload their own.
  Links are checked daily; broken ones fall back to the starter video and the person who added it is told.

## How it's built
- `index.html`, `css/`, `js/`: a static web app (no build step). `vendor/` holds the Supabase browser library.
- `supabase/migrations/`: the database: tables, security rules, and the game logic (pay, streaks, stealing,
  approvals) as database functions, so players can't edit their own cash.
- `supabase/functions/`: `add-kid` (parents create kid logins) and `video-check` (check video links now).
- Hosting: Vercel. Backend: Supabase project `hustle-city`.

## Coming next
- AI photo check (paid add-on), payments for plans, phone reminders.
