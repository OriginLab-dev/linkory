# Linkory login and account flows

Linkory uses the existing React frontend, Express API, and MongoDB database. Shop owners sign in with an email address and password. Workers sign in with a shop code, worker ID, and password. Both use the permanent `/login` page. Express manages sessions and authorizes workspace requests.

The frontend already renders `/`, `/register`, and `/login`. The backend currently exposes only `/api/health`. The flows and contracts below describe the implementation to build. [Product requirements](Resource/idea.md) · [Design references](Resource/linkory-ui-design/design.md)

## Pages and redirects

| Page | Behavior |
| --- | --- |
| `/` | Public homepage. **Try now** opens `/register` and **Sign in** opens `/login`. |
| `/register` | Owner account and business details. Successful registration opens `/shop-ready`. |
| `/shop-ready` | Signed-in owner sees the new shop code, a copy action, and the first-sale setup checklist. |
| `/login` | Shop owner and Worker sign-in forms. Owners with multiple active workspaces proceed to `/select-shop`. |
| `/select-shop` | An owner with a valid workspace-selection session chooses one of their active shops. |
| `/first-password` | A worker with a valid temporary session sets a personal password. |
| `/app` | Protected workspace. A missing or expired session redirects to `/login`. A temporary or workspace-selection session redirects to its required step. |
| `/forgot-password` and `/reset-password` | Owner recovery pages. Enable them when the complete reset flow and email delivery are ready. |

Account pages check the session before rendering a form. A signed-in visitor who opens `/login` or `/register` goes to the route for their current session. During the check, show a loading state. A network or database failure shows a retry state. An authentication response of `401` means the visitor needs to sign in.

## Owner registration

1. Collect the owner's full name, email address, and password. Keep these values in the form while the owner moves between steps.
2. Collect the business name, shop display name, and shop type. Require a description of the shop type when **Other** is selected. Business phone, GSTIN, address, and business description are optional. The initial defaults are INR and `Asia/Kolkata`.
3. Submit both steps to `POST /api/auth/register`. The server validates both steps, normalizes the email, hashes the password, and generates a shareable shop code. Use a database-backed unique index for the email and another for the shop code. Retry only a confirmed shop-code collision, with a bounded retry count.
4. In one MongoDB transaction, create the owner, shop, main location, owner membership, and first session. Set the session cookie after commit. Handle duplicate emails with a message that directs the visitor to sign in. Provide the same sign-in path if the browser loses the response and a retry finds the account already created.
5. Open `/shop-ready`. Show the shop code with a **Copy shop code** button. Link to the workspace and show the next three tasks in order: add the first product, record opening stock, and make the first sale. Link each task directly when its workspace feature is available.

## Owner sign-in

1. The owner selects **Shop owner** and enters their email and password. The server trims and lowercases the email and verifies the password as entered.
2. The server finds active owner memberships for the verified account. With one active membership, it creates a workspace session and opens `/app`. A failed sign-in returns `401` with the message “Invalid email or password.”
3. With multiple active memberships, the server creates a short-lived session that can only list and select the owner's eligible shops, restore that step, or sign out. After the owner selects a shop, the server rechecks the membership, exchanges that session for a workspace session, and opens `/app`.
4. Each independent business has its own shop code and workspace. Branches within one business share its workspace. The workspace session identifies one membership, and the server derives the allowed locations from that membership.

## Worker sign-in and first password

1. An authorized owner provisions a worker with a shop-scoped worker ID, role permissions, and location assignments. The system issues an expiring temporary password. The owner shares the shop code, worker ID, and temporary password with the worker. During initial development, use a test fixture with the same data and expiry until Team settings can create worker accounts.
2. On `/login`, the worker selects **Worker** and enters the shop code, worker ID, and password. The server trims and uppercases the first two fields, resolves the membership by shop and worker ID, and verifies the password. Invalid, expired, or inactive credentials return the same `401` message, “Invalid shop code, worker ID, or password.”
3. The first successful sign-in opens `/first-password` with a limited session. Its expiry is the earlier of the session limit and the temporary password expiry. It permits session restore, first-password change, and sign-out.
4. The worker enters the temporary password and a new personal password. The server verifies the temporary password and expiry, checks that the new password differs, and atomically updates the password, clears the first-password requirement, revokes previous sessions, and creates a new workspace session. The worker continues to `/app`.
5. On later visits, the worker signs in with the personal password. If an owner issues a replacement temporary password, revoke the worker's previous sessions and require a new personal password. When an owner deactivates a worker, revoke that membership's sessions and keep the worker's sales and activity history.

## Session lifecycle and request authorization

- Generate a fresh 32-byte random token and store its SHA-256 digest in MongoDB. Send the raw token only in the `linkory_sid` cookie. Use `HttpOnly`, `SameSite=Lax`, a host-only cookie, and `Secure` on HTTPS deployments. Set `Path=/` and use matching cookie attributes when clearing it. Keep credentials and session tokens out of application logs and browser storage.
- Start with a seven-day absolute lifetime for workspace sessions and ten minutes for limited sessions. Enforce `expiresAt > now` during authentication. A MongoDB TTL index handles eventual cleanup. [MongoDB TTL indexes](https://www.mongodb.com/docs/manual/core/index-ttl/)
- For every protected request, load the session and its current user and membership. Check the credential version, membership status, shop association, required permission, and authorized location as applicable. Derive scope from those records and validate any requested shop or location against it. Limited session types have their own endpoint allowlists. Client-side redirects mirror the server's decisions.
- Keep session responses uncached with `Cache-Control: no-store`. Check the exact configured browser origin on state-changing auth and workspace requests. Use relative `/api` URLs, a Vite proxy in development, and one HTTPS origin for the deployed frontend and API. [OWASP session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) · [OWASP CSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- Logout deletes the current session if present, clears the cookie, and sends the browser to `/login`. Password changes and resets increment the credential version so earlier sessions become invalid, including sessions created by an overlapping login. Revoke a deactivated membership's sessions when disabling it so later reactivation requires a fresh sign-in.

## Password policy and request protection

Use asynchronous Node.js `scrypt` with a random salt, explicit cost parameters, and a stored format version. Benchmark a supported OWASP profile on the deployment target, configure Node's `maxmem` for that profile, and bound concurrent password hashing. Compare derived keys in constant time. Run equivalent hash work for unknown or inactive identities to keep credential failures comparable. [OWASP password storage](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) · [Node.js scrypt options](https://nodejs.org/api/crypto.html#cryptoscryptpassword-salt-keylen-options-callback)

Require at least 15 characters for new personal passwords while passwords are the only authentication factor. Support at least 64 characters, including spaces and Unicode, with a documented upper bound and no silent truncation. Enforce the policy server-side and show it in the relevant forms. Apply rate limits before password hashing by IP and by normalized identity. Store shared limits in MongoDB if running multiple app instances. Rate-limit registration, temporary password attempts, and recovery requests as well. Use generic error bodies and return `429` with retry guidance when throttled. [OWASP authentication](https://cheatsheetseries.owasp.org/cheatsheets/Authentication_Cheat_Sheet.html)

## Owner password recovery

1. The owner submits their email on `/forgot-password`. Return the same message and comparable response timing for eligible and unknown addresses, “If an account exists for that email, a reset link has been sent.”
2. For an owner with a verified recovery address, generate a random reset token. Store its digest, user ID, credential version, and expiry. Send a reset link built from the configured public origin. Add email verification before enabling recovery. Use a development-only mail sink locally and a transactional email provider over HTTPS when deployed. Keep reset URLs out of shared logs and set `Referrer-Policy: no-referrer` on the reset page. A 30-minute expiry is the initial setting. [OWASP password recovery](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)
3. When the owner submits a new password, verify and consume the token atomically with the password update and session revocation. Check the expiry at submission. Concurrent refreshes or submits must yield at most one successful use. After success, return the owner to `/login`.
4. Workers request help from their shop owner through the Team workflow. Linkory workers can have accounts without email addresses.

## API contract

All routes below are under `/api/auth`. Successful responses expose only the fields the screen needs. Error responses carry a stable code and a user-facing message. Use field-level details for input validation.

| Method and route | Request | Result |
| --- | --- | --- |
| `POST /register` | `ownerName`, `email`, `password`, `businessName`, `shopName`, `shopType`, optional business fields and conditional `customShopType` | `201`, workspace cookie, and owner and shop summary including the shop code. Duplicate owner emails return `409` with sign-in guidance. |
| `POST /login` | `mode: "owner"`, `email`, `password` or `mode: "worker"`, `shopCode`, `workerId`, `password` | `200`, new cookie, and current session type. Invalid credentials return `401`. |
| `GET /me` | Session cookie | `200` with `workspace`, `workspace_selection`, or `first_password` session state. Missing, expired, or revoked sessions return `401`. |
| `POST /select-shop` | Workspace-selection cookie and `shopId` | `200`, workspace cookie, and workspace summary for an eligible shop. |
| `POST /change-first-password` | First-password cookie, `currentPassword`, and `newPassword` | `200`, rotated workspace cookie, and workspace summary. |
| `POST /logout` | Session cookie if present | `204`, cookie cleared. |
| `POST /forgot-password` | `email` | Generic `200` response for a valid request, regardless of account existence. |
| `POST /reset-password` | `token` and `newPassword` | `204` on success. Invalid, used, and expired tokens share an error response. |

The workspace summary includes the current user, shop, role, effective permissions, and assigned location IDs. A workspace-selection response includes eligible shop IDs and display names. A first-password response exposes the status needed to render that step. A session with insufficient permission returns `403` on protected routes. When the credential or session store is unavailable, return a retryable service error.

## Database records

| Collection | Auth fields and constraints |
| --- | --- |
| `users` | Full name, normalized owner email when applicable, password hash, and credential version. Enforce uniqueness for stored emails with a partial index and omit email for worker accounts without one. |
| `shops` | Unique normalized shop code, display name, business profile, currency, and time zone. |
| `locations` | Shop ID and location name. Registration creates the main location. |
| `memberships` | User ID, shop ID, role, worker ID when applicable, permissions, assigned locations, active status, first-password flag, and temporary credential expiry. Enforce one membership per user and shop, plus worker ID uniqueness within a shop using a partial index. A worker credential belongs to one shop membership. |
| `sessions` | Unique token digest, user ID, credential version at issue, session type, membership and shop IDs for workspace and first-password sessions, and expiration. Add a TTL index on expiration. |
| `passwordResetTokens` | Unique token digest, owner user ID, credential version at issue, expiration, and consumption state. Add a TTL index on expiration when recovery ships. |

Use transaction-capable MongoDB for registration and credential changes. A local replica set and a suitable hosted replica set both support the intended transaction workflow. Prepare and verify unique indexes before serving auth requests. [MongoDB transaction availability](https://www.mongodb.com/docs/manual/core/transactions-production-consideration/)

## Implementation order and acceptance checks

1. Build the MongoDB records and indexes, password handling, cookie sessions, and authorization middleware.
2. Implement owner registration and sign-in, worker sign-in and first-password setup, workspace selection, session restore, and sign-out. Wire the existing forms through the Vite proxy. Preserve non-password entries after a failed request, support password managers, and prevent duplicate submissions while a request is pending.
3. Test the full flow on desktop and phone. Add owner email recovery when the reset pages and email delivery can be verified together.

| Check | Expected result |
| --- | --- |
| Register twice concurrently with the same email | One registration succeeds. A failed transaction leaves no partial shop, location, membership, or session. |
| Register, refresh, and sign out | The shop code is available after registration. Refresh restores the signed-in session. After sign-out, `/me` returns `401` and `/app` leads to `/login`. |
| Sign in as an owner with two active shops | The owner chooses an eligible shop. Direct API requests using a different shop remain outside that session's scope. |
| Sign in with a temporary worker password | Workspace APIs deny access until password setup. The temporary password and earlier session stop working after the change. |
| Reuse a worker ID in two shops | Each worker can sign in only with the matching shop code, worker ID, and password. |
| Revoke a worker, expire a session, or reset a password | The next protected request using an affected session is denied, including direct API requests. |
| Request or submit a reset twice | Recovery requests use the same response for known and unknown emails. Only one submission can consume a valid token. |
| Make repeated failed sign-ins or send a cross-origin write | Rate limits apply to failed attempts. The cross-origin write is rejected. |
| Use a keyboard and a phone | Role switching, errors, required steps, clipboard feedback, and sign-out work with visible focus and readable feedback. |
