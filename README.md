# Jr High Career Fair Scheduler

A zero-setup browser tool for scheduling Jr High students into career fair rooms using **Google Forms** survey rankings (1–4) and a **Master Student Roster CSV**, matched automatically by **email**.

## How to Open

Double-click **`index.html`** in Finder to open it directly in your browser (Chrome, Safari, Edge, or Firefox). No server, installation, or internet connection is required.

## Quick Start

1. **Presenters & Settings:** Add each presenter, their career topic, room/location, and optional max capacity. Choose `1 Session` (default) or `2–4 Rotations` (no repeat careers).
2. **Upload CSVs:**
   - **Master Student Roster CSV:** Upload your full list of students (with their school email, name, and optional grade/homeroom).
   - **Google Form Survey CSV:** Export responses from Google Forms (`Responses → ⋮ → Download responses (.csv)` or export from Google Sheets).
   - The tool matches survey responses to students by **email** (case-insensitive), keeps the latest submission if a student submitted twice, flags any unmatched emails for 1-click linking, and identifies students who did not fill out the survey.
3. **Generate & Balance:** Click **Generate Balanced Schedule**. Survey respondents get priority for their 1st–4th choices while rooms stay evenly balanced; students who didn't fill out the survey are automatically placed into remaining open spaces. You can also manually move any student between rooms.
4. **Export & Print:** Download CSV schedules (by student or by room) or print per-room attendance sheets and a master student lookup directory.

## Recommended Google Form Setup

1. Go to **Settings → Responses → Collect email addresses** and select **Verified** (if students use school Google accounts) or **Responder input**.
2. Add a **Full Name** short-answer question as a backup.
3. Ask students to rank their top 4 careers using either:
   - **4 Dropdown questions** (`1st Choice`, `2nd Choice`, `3rd Choice`, `4th Choice`) with identical career names, **or**
   - A **Multiple Choice Grid** with rows `1st Choice`–`4th Choice` and columns for each career (turn on **Limit to one response per column** in the `⋮` menu).

## Running Automated Tests

```bash
node --test tests/scheduler.test.js
```
# career-fair-scheduler
# career-fair-scheduler
