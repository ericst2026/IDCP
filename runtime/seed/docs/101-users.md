# Users
<!-- section: admin -->

**Admin → Users** is where admins let people in and decide what they may do: accounts, roles, sign-up requests and passwords. How people may sign up or sign in (registration, PMIS or Mattermost accounts) is set on [Settings → Accounts](/docs/settings#accounts).

## Users and roles

| Role | Can |
|---|---|
| **viewer** | see everything; change nothing |
| **engineer** | create flows and operators; change and run only their own (or those where they are a co-editor) |
| **admin** | everything: users, settings, official operators, storage, data sources, docs |

Admins manage accounts under **Admin → Users**:

| Action | How | Good to know |
|---|---|---|
| **Add user** | User ID (empty: made from the email), email, name, role, password (twice) | The role is **Engineer** unless you pick another. The password must be as long as *Settings → Accounts → Password length* asks. |
| **Change a role** | the role list in the user's row, or **Edit** | Applies at once. You cannot change your own role: another admin must do it. |
| **Edit** | the pencil: name, User ID, role, a new password | Leave the password empty to keep the current one. |
| **Reset password** | the key icon | See *Accounts → Forgotten passwords* below. |
| **Disable / Enable** | the button in the row | A disabled account cannot sign in. What it owns stays: hand it over on each flow's or operator's page. |

There is no *delete* for accounts: disable them instead, so the history (who ran or changed what) keeps its names.

**The last admin is protected.** IDCP refuses to disable the last active admin or to take the admin role away from them, and nobody can remove their own admin access.

Someone else's flow opens read-only with **Save as my copy**; admins can hand a flow or operator to another owner, and add or remove its **co-editors** (people who may edit, publish and run it besides the owner; see [Building flows](/docs/building-flows) → Owner and co-editors). Schedules and sensors still start runs on their own.

## Accounts

- **User ID and email:** every account has a User ID (e.g. `jsmith`), an email and a name. Sign in with the User ID **or** the email. A User ID has 3 to 32 characters: lower-case letters, digits, `.`, `_` and `-`, starting with a letter or a digit. Pages show people by their User ID.
- **Ask for an account:** on the sign-in page, **Register** (under the sign-in box) opens the form; **Request account** sends a request (User ID, name, email, password). The account cannot sign in until an admin approves it. Admins get a `user.registered` notification.
- **Approve or reject:** requests wait at the top of **Admin → Users** (*Waiting for approval*). Pick the role (**Viewer** is preselected) and **Approve**, or **Reject**: the request is removed and the person may ask again. While a request waits, the same email or User ID cannot ask a second time.
- **Switch registration on or off:** *Admin → Settings → Accounts → Registration*. When it is off, the **Register** link disappears and only admins create accounts. (The environment value `IDFP_ALLOW_REGISTRATION=0` only gives the starting value of a new installation; the setting wins after that.)
- **Your account:** the round initial at the top right opens your menu: **Account** (your name, your password, your preferences, your flows, operators and runs) and **Log out**.
- **Forgotten passwords:** there is no email reset. An admin uses **Reset password** (the key icon) in Users: the password becomes `12345678`, shown once to the admin to pass on. Its owner sees a banner and is asked to choose a new one on the Account page at the next sign-in. The reset password works even when *Password length* asks for more than 8 characters; the new password chosen afterwards must follow the rule.
- **Accounts from other systems:** people can also sign in with their PMIS or Mattermost account, if an admin set that up (*Settings → Accounts*, see below).
