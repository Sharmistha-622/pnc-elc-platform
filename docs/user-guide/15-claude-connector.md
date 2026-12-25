# 15. Asking Claude about the org chart

> **In this chapter.** How to connect Claude to the ELC directory so you can
> ask it who someone's manager is, who's in a team, or how the organisation
> fits together — and what it will and won't tell you.

> **Not live yet.** The connector is being built (issue #258). This chapter
> is written ahead of it so the steps are ready and can be checked. The
> address you'll paste in step 2 doesn't exist until then, and the exact
> wording of Claude's menus may differ slightly from what's written here.
> Nitin will confirm both at the first test.

---

## What this is

Claude can be given access to the ELC directory, so that instead of you
looking someone up, you can just ask:

> *"Who does Priya report to?"*
>
> *"Who's in the Alumni Growth team?"*
>
> *"Who should I send this onboarding question to?"*

Claude reads the same directory you'd see if you opened ELC yourself. It
cannot see anything you couldn't.

This is **read-only**. Claude cannot change anyone's team, manager, title or
anything else through it. There is simply no way for it to do so — the
connector has no "change" function in it at all.

---

## What it can answer

| You ask | It answers from |
|---|---|
| "Who is Arun Mehta?" | Name, work email, job title, team, seniority level, manager |
| "Who's in the Platform team?" | Everyone in that team — or that sub-team |
| "Who reports to Sana?" | Her direct reports |
| "What's the reporting line above Dev?" | Dev → his manager → her manager → up to the top |
| "Show me the team structure" | The whole team tree, with who heads each team |

Sub-teams work the same as teams. You can say *"Platform"* or
*"Tech › Platform"* — either finds it.

---

## What it will not tell you

Claude sees exactly seven things about a person, and nothing else:

1. Name
2. Work email
3. Job title (designation)
4. Team, with its full path
5. Seniority level and where it sits in the order
6. Their manager's name and work email
7. Whether they head a team

**Not** salary. **Not** personal email, phone number, home address or ID
numbers. **Not** appraisal results, feedback, confirmation decisions or
anything from a review. **Not** bank details. None of those are in the part
of the database the connector can reach, and the ones that live in the vault
are on a separate system the platform can't read at all.

It also only knows about people who **currently work here**. Someone who has
left doesn't appear, and asking about them gets "no match" rather than
"they've left" — which would itself be telling you something about them.

---

## Setting it up

### If you're setting it up for everyone (Nitin, once)

1. In Claude, open your organisation's settings → **Connectors**
2. Choose **Add custom connector**
3. Give it a name — *ELC Org Directory* — and paste the server address (`https://<elc-domain>/api/mcp`)
4. Make it available to the organisation
5. Connect it yourself once, to check the sign-in works

After that, everyone else only does the short version below. They never paste
an address.

### If you're an ELC user (everyone else)

1. In Claude, open **Settings → Connectors**
2. Find **ELC Org Directory** in the list and click **Connect**
3. A browser window opens asking you to sign in with Google — choose your
   **@navgurukul.org** account
4. Approve the request
5. Done

**You only do this once.** After that it stays connected and renews itself.
You won't be asked to sign in again unless you disconnect it or your account
changes.

### Checking it worked

Ask Claude something only the directory would know:

> *"Using the ELC directory, who is my manager?"*

If it answers with the right name, you're connected.

---

## Who can use it

You need **all three**:

| Requirement | Why |
|---|---|
| A `@navgurukul.org` Google account | The connector refuses any other domain, the same way ELC does |
| An active employee record in ELC | The directory has to know who you are to answer as you |
| Access to Claude in the NavGurukul organisation | That's where the connector lives |

If you're in the Claude organisation but not in the ELC directory — a
contractor or an advisor, say — the connector will refuse you. That's working
as intended, not a bug. Ask PnC if you think your record is missing.

---

## What other people can see about you

The same things anyone can already see by opening ELC or looking you up in
Slack: your name, work email, job title, team, level and manager.

Your work email became visible to all staff on 21 December 2026, by the same
reasoning — it's already in the Google Workspace address book and in Slack.
Nothing personal was added to the directory to make this connector work.

---

## If it doesn't work

| What you see | What it means | What to do |
|---|---|---|
| "Could not connect" | The sign-in didn't finish | Try **Connect** again and watch for a blocked pop-up window |
| It asks you to sign in every time | Your browser is clearing the session | Try a different browser, then tell the Platform team |
| "You do not have access" | Your account isn't an active employee in ELC | Ask PnC to check your record |
| Claude answers from memory instead of the directory | It didn't realise it should look | Say *"using the ELC directory"* in your question |
| Someone's details are wrong | The directory is wrong, not Claude | Fix it in ELC (Users & Roles, or ask PnC) — Claude will pick it up |

---

## Getting help

Anything about **what the directory says** — a wrong manager, a missing
person, the wrong team — is PnC's, and is fixed in ELC itself.

Anything about **the connection** — signing in, the connector not appearing,
an error message — goes to the Platform team.
