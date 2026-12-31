# StitchHub

StitchHub is a professional, responsive multi-vendor tailoring marketplace built with HTML, CSS, modular JavaScript and Firebase.

## GitHub Pages deployment

The frontend lives at the repository root: its public HTML pages are alongside the `admin/`, `customer/`, and `tailor/` portal directories and the `css/`, `js/`, `images/`, `videos/`, `fonts/`, and `libs/` asset directories. The `Deploy StitchHub to GitHub Pages` workflow stages only those website files, including `.mjs` modules and nested libraries. Firebase rules, Cloud Functions, the payment backend, dependencies, and local configuration are not published as Pages content.

In the repository's **Settings → Pages → Build and deployment**, set **Source** to **GitHub Actions**. The workflow deploys on pushes to `main` and can also be started manually from the **Actions** tab. Direct page refreshes work because the site uses real `.html` files rather than client-only routes.

The Pages site is available at `https://manju102006.github.io/Stitch-Hub/`. GitHub Pages serves the static frontend only; Firebase services and the existing payment backend remain separately hosted and configured. If Firebase Authentication rejects sign-in from the Pages site, add `manju102006.github.io` under **Firebase Console → Authentication → Settings → Authorized domains**.

To publish a change from PowerShell:

```powershell
Set-Location "C:\Users\manju\Downloads\StitchHub"
git status
git add .github/workflows/deploy-pages.yml README.md
git commit -m "Configure GitHub Pages deployment"
git push origin main
```

The first deployment starts after the push. Subsequent frontend changes should be committed and pushed to `main`; the same workflow runs automatically.

## Stage 1 delivered

- Premium StitchHub design system and responsive homepage
- Shared header and footer
- Public discovery, services, gallery, pricing, process, about and legal pages
- Firebase Authentication foundation
- Customer and tailor registration; customer, tailor and trusted-admin login routing
- Tailor verification and account-status states
- Protected customer, tailor and admin dashboard shells
- Live admin dashboard statistics and secure tailor application review
- Firestore profile and tailor profile creation
- Initial Firestore security rules and indexes
- Firebase Hosting, emulator and Functions configuration

Customer, tailor and admin portal pages are implemented. Razorpay advance payments use the separate Test Mode Express service below; checkout remains unavailable until that service is configured and deployed.

## Portal pages

Sign in with the corresponding account role and use the portal sidebar to access:

- **Customer:** dashboard, Find Tailors, Tailor Details, My Bookings, Booking Details, My Measurements, My Designs, Quotations, Payments, My Profile and Notifications. Existing saved-tailor, design wishlist, reviews, support and messages pages remain available from the customer navigation.
- **Tailor:** dashboard, Booking Requests, My Orders, Order Details, Quotations, Payments, Customer Measurements, My Designs, Services, My Profile and Verification. Existing availability, specialisation, reviews, notifications and messages pages remain available from the tailor navigation.
- **Admin:** dashboard and booking management, measurements, customer and tailor accounts, designs, complaints, payments, reports, notifications and settings.

Pages share the role-protected portal navigation. Existing dashboard sections remain the source for workflows such as booking management and tailor application approvals.

## Notifications and browser push

Customer, tailor and admin portal pages use the existing `notifications/{notificationId}` collection. Each record is addressed by `userId`; the portal listens to that user's latest 50 notifications and separately listens to unread records for the live bell count. Users can mark only their own notifications as read. Admin announcements are still individually addressed to active customer or tailor accounts; the Firestore rules restrict announcement creation to trusted admins.

Cloud Functions create idempotent activity notifications for booking requests and status changes, quotation responses, captured and failed payments, messages, tailor and payout-account verification, and delivery updates. Captured-payment notifications are created from trusted `paymentLedger` documents, not browser checkout results. A notification-created Function sends data-only FCM messages to the recipient's `fcmTokens`; invalid/expired registrations are deleted and partial failures are logged and retried. Delivery markers make duplicate sends less likely. Message push text does not include private message content.

Browser push is opt-in: a customer, tailor, or admin must click **Enable Browser Notifications** on their notification page before permission is requested. The public VAPID key already configured in `js/push-notifications.js` is not a private credential. The root-scoped `firebase-messaging-sw.js` uses the same public Firebase Web App configuration as `js/firebase-config.js` and the existing `images/logo.png` notification icon; it must be hosted at the site root. Admin SDK credentials remain server-side in the deployed Functions runtime.

Before enabling production push, verify in Firebase Console → Project settings → Cloud Messaging that Web Push is enabled and that its public key matches the existing configured key. Do not replace it with an invented key. The browser config and service worker both target the project already set in `js/firebase-config.js`. Gen 2 notification Functions use the existing default `us-central1` location; the Razorpay webhook remains explicitly in `us-central1`.

Install Functions dependencies and run the notification workflow and rules tests:

```powershell
Set-Location ".\functions"
npm install
npm run test:push-worker
npm run test:notifications-emulator
npm run test:admin-emulator
```

By default, browser pages—including pages served from `localhost`—use the Firebase project configured in `js/firebase-config.js`. Local signup, booking, and payment actions can therefore write to that project. To use the local Auth, Firestore, and Functions emulators instead, start them with `firebase emulators:start --only auth,firestore,functions`, then set `localStorage.setItem("stitchhub.useFirebaseEmulators", "true")` in the local site's browser console and reload. Remove the setting with `localStorage.removeItem("stitchhub.useFirebaseEmulators")` to return to the configured Firebase project. Emulator data is separate from production data.

Deploy the notification triggers and secure Firestore rules/indexes, then publish the portal and service worker:

```powershell
firebase deploy --only firestore:rules,firestore:indexes
firebase deploy --only functions:createBookingActivityNotifications,functions:createCapturedPaymentNotifications,functions:createFailedPaymentNotifications,functions:createMessageNotifications,functions:createTailorVerificationNotifications,functions:createBankVerificationNotifications,functions:createDeliveryNotifications,functions:sendNotificationPush
firebase deploy --only hosting
```

For end-to-end push verification, sign in as a customer, tailor, and admin on a supported HTTPS browser, enable browser notifications on each account, then exercise a booking, quotation response, payment, message, verification or delivery update. Check the in-app notification page and bell count first, then check foreground and background push delivery and click-through. The worker test validates display and role destinations; the emulator suite validates delivery retries, token cleanup, and the no-token path. Real browser delivery requires Firebase Console configuration and a deployed project.

## 1. Prerequisites

- A modern browser
- Node.js 20 or newer
- Firebase CLI:

```powershell
npm install -g firebase-tools
```

Optional for a local static server:

```powershell
py -m http.server 5000
```

Open `http://localhost:5000`.

## 2. Create a Firebase project

1. In Firebase Console, create a project.
2. Enable **Authentication → Sign-in method → Email/Password**.
3. Create a **Cloud Firestore** database.
4. Register a **Web App** in Project Settings.
5. Copy the web configuration values.

Enter those values only in `js/firebase-config.js`:

```javascript
export const firebaseConfig = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "..."
};
```

Never add a service-account JSON, private key or Admin SDK credential to frontend files.

## 3. Run locally

From the project folder:

```powershell
firebase login
firebase use --add
npm run serve
```

For a static browser preview only:

```powershell
py -m http.server 5000
```

### Camera-based body measurement preview

The customer portal's **My 3D Measurements** page includes an optional, in-browser camera workflow. It uses the existing Firebase Authentication and `measurements` collection; captured camera frames are processed in memory and are not uploaded or saved. Camera access requires `localhost` or HTTPS and the customer's explicit browser permission.

The browser loads these pinned, free/open-source libraries from their public CDNs; no new npm dependency or paid API is required:

- MediaPipe Tasks Vision `0.10.22` with the full Pose Landmarker model for pose landmarks.
- OpenCV.js `4.10.0` for background-colour silhouette masks and row-width sampling.
- Three.js `0.170.0` for the interactive customer and tailor avatar previews. The customer measurement page already used this version.
- Firebase Web SDK `10.14.1`, already used by the app.

Run the local preview with `py -m http.server 5000` and open `http://localhost:5000/customer/measurements.html`. The browser needs an internet connection to retrieve the pinned libraries, WASM runtime and pose model. To publish the Firestore rule changes, deploy `firestore.rules` using the existing Firebase CLI setup:

```powershell
firebase deploy --only firestore:rules
```

The scanner checks visible MediaPipe landmarks, estimates shoulder/limb lengths from landmark coordinates calibrated using the customer's entered height, and only estimates circumferences when OpenCV can obtain plausible widths from both front and side silhouettes. Circumferences use an elliptical cross-section approximation. Camera perspective, clothing, posture, lighting and background can substantially affect results; unavailable values remain blank for manual entry. Every scan estimate is unverified until the customer checks it against a measuring tape. These are not medical measurements and are not guaranteed to be suitable for tailoring.

General body profiles store `heightCm`, `measurementSources`, `confidenceStatus`, `verificationStatus`, a bounded history of the last ten saved versions, and avatar proportions alongside the existing profile fields. Measurement documents are readable by their owner and authorized admins only; tailor access is through the immutable `measurementSnapshot` on bookings assigned to them. Later profile edits do not change an order's measurements. Admins see aggregate counts plus a short list of recently created profiles. Existing measurement profiles and booking fields remain supported.

Firebase emulator details:

- Hosting: `http://127.0.0.1:5000`
- Emulator UI: the URL printed by Firebase CLI

The frontend uses the configured Firebase project unless the local emulator opt-in is enabled. For signup/login tests that create or modify accounts, use the Auth emulator or a dedicated Firebase test project; do not test with production customer data.

## 4. Deploy Firestore rules and hosting

```powershell
firebase deploy --only hosting,firestore:rules,firestore:indexes,storage
```

Admin tailor approvals use Firestore batch writes and security rules; they do not require Firebase Cloud Functions or a Blaze plan.

## Quotation management

After a booking is accepted, the assigned active, approved tailor can create or revise a quotation using the existing form. A single Firestore transaction saves the breakdown, customer/tailor/booking association, totals, notes, customer visibility, status and timestamps on the booking document, and creates the customer notification. This uses the existing Firestore database and does not require Cloud Functions, Firebase Storage, or a Blaze plan. Both the customer dashboard and **My Bookings** show the received quotation; customers can accept, reject, or request changes. Firestore rules authorize only the assigned approved tailor to submit a quotation and let the customer update only their response, never the prices.

Run the Firestore emulator tests from the Functions folder:

```powershell
npm run test:admin-emulator
```

## Fabric arrangement

New customer bookings save fabric provider, handover method, and method-specific details in the booking's `fabricArrangement` map. Customer and tailor dashboards show the same live status; the assigned approved tailor can schedule or reject pickup requests, report an issue, and confirm actual receipt. Receipt is never set automatically, and Firestore rules restrict handover updates to the assigned tailor without allowing changes to the customer's submitted handover details.

The handover status is independent of the booking's stitching stage. Its supported values are `Awaiting Handover`, `Pickup Requested`, `Pickup Scheduled`, `In Transit`, `Fabric Received`, and `Issue Reported`.

## Fabric tracking

Each booking also creates one `fabricTracking/{bookingId}` record. Customer-supplied fabric stores its name, colour, quantity, unit, description, expected handover date and private Storage photo paths. The assigned tailor records receipt quantity/photos, issues, inspection, stitching and delivery progress. Updates are restricted to the assigned approved tailor and appended to the record's timestamped timeline. Tailor-supplied fabric uses a separate `Requested` → `Sourcing` → `Procured` → `Ready for Stitching` procurement workflow.

Fabric images are stored under `fabricTracking/{trackingId}/{uploaderUid}/` in Firebase Storage. Storage rules permit reads only to the record's customer and assigned tailor, and uploads only to that customer (for customer-supplied fabric) or approved assigned tailor. The local `serve` command starts the Storage emulator alongside Auth and Firestore.

Fabric photos are displayed using authenticated Storage SDK reads, not shareable download-token URLs. Apply the bucket CORS policy for the website's local and Firebase Hosting origins before using photo previews in a deployed site:

```powershell
gcloud storage buckets update gs://stitch-hub-7890a.firebasestorage.app --cors-file=storage.cors.json
```

This optional `gcloud storage` command only updates Firebase Storage image-preview CORS; it is unrelated to the Render payment service and is not required to deploy or run payments. Add any custom hosting origin to `storage.cors.json` before applying the policy. CORS does not grant data access; Firebase Storage rules still enforce the customer/tailor permissions.

Run the focused Firestore/Storage rules test from the Functions folder:

```powershell
Set-Location ".\functions"
npm run test:fabric-tracking-emulator
```

Deploy hosting, Firestore rules/indexes and Storage rules from the repository root:

```powershell
firebase deploy --only hosting,firestore:rules,firestore:indexes,storage
```

The quotation workflow does not use callable functions. Razorpay payments use the separate Express service described below; the service is Test Mode only and no client action can mark a booking paid.

## Razorpay Test Mode payments

The Express API reuses the existing `bookings` and `payments` collections. It creates one idempotent Razorpay order per accepted quotation version, derives the amount from `advanceAmount` in Firestore, and updates the booking to `Paid` only after Razorpay reports a captured payment. Checkout callbacks are verified against Razorpay's API; signed `payment.captured` and `payment.failed` webhooks provide delayed reconciliation.

### Local setup

Use Node.js 22 or newer. From the repository root:

```powershell
if (-not (Test-Path payment-backend\.env)) {
  Copy-Item payment-backend\.env.example payment-backend\.env
}
Set-Location payment-backend
npm install
# Edit .env locally: set NODE_ENV=development, use a local credentials file or Firestore emulator,
# and enter your private Razorpay Test Mode credentials and allowed local website origins.
npm run dev
```

`payment-backend/.env.example` contains placeholders only. Configure these values in your private `payment-backend/.env`:

| Variable | Purpose |
| --- | --- |
| `NODE_ENV` | Set to `development` locally and `production` on the deployed HTTPS host. |
| `PORT` | Set automatically by Render; local development defaults to `3001`. |
| `FIREBASE_PROJECT_ID` | Existing Firebase project ID, `stitch-hub-7890a`. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to a private service-account JSON file. Keep local credentials outside the repository; Render uses a Secret File. |
| `RAZORPAY_KEY_ID` | Razorpay Test Mode Key ID; it must begin with `rzp_test_`. |
| `RAZORPAY_KEY_SECRET` | Private Razorpay Test Mode key secret; server only. |
| `RAZORPAY_WEBHOOK_SECRET` | Signing secret configured for the Razorpay webhook endpoint. |
| `PAYOUT_ENCRYPTION_KEY` | Long random server-only key used to encrypt tailor beneficiary details. Keep it stable and backed up; losing or rotating it without migration makes existing details unreadable. |
| `CLIENT_ORIGINS` | Comma-separated exact browser origins allowed by CORS (no trailing slash). |

The shared frontend setting is `js/payment-api-config.js`: local pages use `http://127.0.0.1:3001`; replace the Render placeholder there once the service URL is available. Production must use HTTPS.

### Test

The API tests use the Firestore emulator and a mocked Razorpay provider; they do not charge a card or require real credentials:

```powershell
firebase emulators:exec --config firebase.json --project demo-stitchhub --only firestore "npm --prefix payment-backend test"
```

For a manual Razorpay Test Mode run, configure the test credentials, start the API and website, accept a quotation, then use Razorpay's Test Mode checkout. Also test a declined/cancelled checkout and confirm the booking remains unpaid. Automated tests use mock credentials and the Firestore emulator; a manual Razorpay Test Mode checkout has not been exercised.

### Deployment and webhook configuration

Deploy the existing Express API as a Render Web Service using the beginner-friendly [Render deployment guide](payment-backend/RENDER_DEPLOYMENT.md). No Google Cloud Run service, gcloud CLI, or gcloud authentication is needed for the payment backend.

#### Firebase Cloud Functions webhook

The existing `functions/` deployment also has a separate Razorpay webhook. Do not configure both it and the Render `/api/payments/webhook` endpoint for the same Razorpay event flow; use only one destination to avoid duplicate payment processing.

If Razorpay is configured to deliver events to the Firebase Cloud Function, deploy that endpoint after setting the `RAZORPAY_WEBHOOK_SECRET` secret:

```powershell
firebase deploy --only functions:razorpayWebhook
```

The Firestore rules keep `payments` read-only to browser clients and prevent browser/admin-client changes from setting a booking to `Paid`; the Admin SDK service is the only writer for verified payment state.

The emulator rule test includes checks that clients cannot change quotation amounts or payment status:

```powershell
Set-Location ".\functions"
npm run test:admin-emulator
```

### Delivery confirmation and tailor settlements

Tailors record delivery through the authenticated payment API. It updates the existing booking `status` and `stage` fields to `Delivered`, sets `deliveredAt` and the fixed `deliveryAcceptanceDeadline` (72 hours later), initializes `deliveryAcceptanceStatus` to `awaiting_customer`, and sets `payoutStatus` to `pending_confirmation`. Legacy delivered bookings are initialized through an owner-checked backend endpoint when opened by their customer (or through admin reconciliation). A genuine `deliveredAt`/`deliveryDate` is preserved; if no delivery timestamp can be recovered, the backend records `deliveryAcceptanceInitializationSource: "initialization_time_used"` and `deliveryWindowStartedAt`, and starts the 72-hour period at that time. Manual confirmation uses `customerAcceptedAt`; scheduled confirmation uses `autoAcceptedAt`. A successful manual customer confirmation attempts settlement creation immediately; the booking-write and payment-ledger Cloud Functions also reconcile it idempotently. Disputes use `deliveryDisputeReason`, `deliveryDisputedAt`, and `deliveryDisputeStatus`. Settlements remain in `tailorSettlements/{bookingId}` and use integer paise. Browser clients cannot mark an order delivered or edit delivery-acceptance and payout fields. Customers can confirm or report an issue during that window. The scheduled `autoAcceptDeliveredBookings` function checks for expired, undisputed deliveries every 15 minutes. Its first execution has not been verified until the function is deployed and observed in Firebase logs.

Every payment ledger entry is keyed by its Razorpay payment ID. Checkout verification fetches the payment directly from Razorpay after checking the order/payment signature; either webhook destination verifies Razorpay's raw-body HMAC signature and matches the captured event to its saved order, amount, and currency. The Express and Firebase webhook paths record both advance and balance captures idempotently. The Admin Payout Management page offers **Verify and recover payments** for legacy paid attempts with missing ledger entries and **Reconcile settlement** when captured ledgers and customer acceptance exist but a settlement is missing. Payment recovery verifies each candidate directly with Razorpay; settlement reconciliation uses only the existing captured ledger records. Neither action changes existing successful payment transactions, and both are idempotent.

Deploy the backend and scheduled functions separately:

```powershell
firebase deploy --only firestore:rules
firebase deploy --only functions:autoAcceptDeliveredBookings,functions:createSettlementOnBookingWrite,functions:createSettlementOnPaymentLedgerWrite
```

The scheduled function requires a Firebase project with Cloud Scheduler support/billing enabled. No additional scheduler secret or environment variable is required. Deploy `payment-backend/` as the existing Render service to activate its customer, dispute-resolution, and admin settlement APIs, then deploy the customer/admin/tailor portal changes to Firebase Hosting:

```powershell
firebase deploy --only hosting
```

Commission is read from `platformSettings/commission.percent` and defaults to 10%. No payout provider is configured, so admin approval does not transfer funds. After the admin completes a bank transfer outside StitchHub, the Admin Payout Management page can record its reference, date, and exact approved amount. Recording is restricted to admins, requires verified tailor bank details, and is idempotent; it does not initiate or independently verify the external transfer.

## 5. Set up and verify the first admin

The one-time first-admin promotion script is [functions/scripts/promote-admin.js](./functions/scripts/promote-admin.js). It accepts exactly one existing Auth UID, reads the Firebase project ID from the frontend configuration, verifies the Auth user and matching `users/{uid}` profile, then sets the admin custom claims and updates that profile to `role: "admin"` and `accountStatus: "active"`. It fails rather than creating a missing profile. Normal signup never offers an admin role.

### Prepare trusted credentials

Run this only on a trusted administrator workstation with a service account that has the minimum required permissions: update Firebase Authentication users/custom claims and update the matching Firestore profile. Store its JSON key outside this project folder, then set the path in the current PowerShell session:

```powershell
$env:GOOGLE_APPLICATION_CREDENTIALS = "C:\private\stitchhub-admin-service-account.json"
```

Never copy the JSON into the repository, frontend, or deployment artifacts. The script rejects credential paths inside this project. The Admin SDK project ID is read directly from `js/firebase-config.js`, so it targets the same Firebase project as the StitchHub frontend.

Install the existing Functions dependencies once if needed:

```powershell
Set-Location "C:\Users\manju\Downloads\Stitch Hub\functions"
npm install
```

### Promote the first admin

Create the account through the normal customer signup flow first. In Firebase Console → **Authentication → Users**, copy the exact UID for that account. Run the script once for that UID:

```powershell
Set-Location "C:\Users\manju\Downloads\Stitch Hub\functions"
node .\scripts\promote-admin.js "EXISTING_AUTH_UID"
```

Replace `EXISTING_AUTH_UID` with the one UID you copied. The script does not enumerate or promote other users.

The admin portal reads `users.role`, `tailors.verificationStatus`, and successful `payments` records from Firestore. This repository does not yet include a payment writer/schema; the gross total currently expects `payments.status` to be one of `success`, `successful`, `succeeded`, `captured`, or `paid`, with a numeric `payments.amount` stored in INR. Adjust that mapping in `js/admin-dashboard.js` to match the trusted payment writer before relying on totals if your payment documents use a different schema.

Tailor approval/rejection uses an atomic Firestore batch from the admin portal. Firestore rules require trusted admin claims and use `getAfter()` to verify that `tailorVerifications/{uid}.verificationStatus`, `tailors/{uid}.verificationStatus`, and `users/{uid}.approvalStatus` all change together from a pending application. The same rules prevent owners from approving or rejecting their own application or changing these status fields directly.

After the script succeeds, log out of StitchHub using the site's logout control, then log in again. Signing out and back in makes Firebase issue a new ID token containing the custom claims; simply refreshing the page may not refresh the token. Verify that:

1. Firebase Authentication still shows the same UID.
2. The user's ID token has `admin: true` and `role: "admin"` (use a trusted Admin SDK diagnostic or Firebase Auth token verification on a trusted backend; never paste tokens into online tools). A CLI check that prints stored claims without printing an ID token is:

   ```powershell
   node .\scripts\manage-admin.js verify "EXISTING_AUTH_UID" "stitch-hub-7890a"
   ```

3. Opening `/admin/dashboard.html` reaches the admin portal.
4. Firestore `users/{uid}` now has `role: "admin"` and `accountStatus: "active"`.
5. After deploying rules, an admin-only Firestore operation succeeds for this account, while a regular customer/tailor account is denied.

Deploy Firestore rules before testing admin-only operations:

```powershell
firebase deploy --only firestore:rules
```

### Revoke admin access

From the same trusted workstation, run:

```powershell
node .\scripts\manage-admin.js revoke "EXISTING_AUTH_UID" "stitch-hub-7890a"
```

The script removes the admin claim and preserves other custom claims. If the account was promoted with `promote-admin.js`, supply its original role as the final argument (normally `customer`; the script restores it before revoking):

```powershell
node .\scripts\manage-admin.js revoke "EXISTING_AUTH_UID" "stitch-hub-7890a" customer
```

Use `tailor` instead for a tailor account. The user must sign out and sign in again. Their next protected-page check will route them according to their restored profile role. Never revoke the only admin without first granting and verifying another trusted admin.

## 6. Registration behavior

- Customers are created with the `customer` role.
- Tailors are created with `tailor` role and `pending` verification status.
- Approved tailors can use the tailor dashboard.
- Pending tailors are redirected to verification.
- Rejected or suspended tailors are redirected to account status.
- Admin access and the `users/{uid}.role` promotion are performed only by the trusted Admin SDK script; normal signup and profile completion accept only customer or tailor.
- The admin dashboard and login routing check `getIdTokenResult(true)` and require `claims.admin === true`; Firestore rules additionally require both trusted admin claims.
- Login waits for the UID-based Firestore profile lookup before redirecting.
- A missing profile opens an explicit completion form; it never creates an admin profile.

## 7. Test authentication and Firestore

1. Deploy the current Firestore rules and indexes:

   ```powershell
   firebase deploy --only firestore:rules,firestore:indexes
   ```

2. Open `http://localhost:5000/signup.html` (or your Firebase Hosting URL).
3. Register a customer using a new email and a valid Indian mobile number.
4. In Firebase Console → **Authentication → Users**, confirm the account exists.
5. In Firestore → **Data → users**, confirm a document exists whose document ID equals that account's UID. It should include `fullName`, `email`, `phone`, `role: "customer"`, `accountStatus: "active"`, and server-generated timestamps.
6. Confirm signup navigates to `/customer/dashboard.html`. Refresh that page; the auth-state guard should keep the signed-in customer there.
7. Log out, then register a tailor with business details. Confirm `users/{uid}` and `tailors/{uid}` were created, and that `verificationStatus` is `pending`.
8. Confirm the tailor goes to `/tailor/verification.html` after signup and after a later login.
9. Sign in with an admin account, review the pending tailor in `/admin/dashboard.html`, and approve it. Confirm the tailor's Firestore `verificationStatus` and user `approvalStatus` become `approved`, then sign in as the tailor and confirm access to `/tailor/dashboard.html`.
10. Reject a separate pending tailor and confirm that login routes to `/tailor/status.html?status=rejected` with an application-rejected message.
11. Log out, sign in as the customer, then try `/tailor/dashboard.html` and `/admin/dashboard.html`. The guard must redirect to the authorized customer portal.
12. Log out and confirm the protected-page guard returns to `/login.html`.
13. Confirm the logout button clears the Firebase session; refreshing a protected page should return to login.
14. A user-selected role or Firestore `role: "admin"` without the trusted custom claims must not grant admin access or permit approval operations.

To check the browser-side Firestore result, open browser developer tools → **Network** and **Console**. A denied Firestore write shows an error rather than a success redirect. Re-check that deployed rules match this repository and that Authentication and Firestore use the same Firebase project.

## 8. Firestore collections

Portal workflows use collections including `users`, `tailors`, `services`, `categories`, `designs`, `measurements`, `bookings`, `quotations`, `payments`, `reviews`, `notifications`, `supportTickets`, `tailorAvailability`, and `savedTailors`. Collection access is scoped by Firestore rules; customer measurement profiles are private, and tailors see only immutable measurement snapshots on assigned bookings.

Use Firestore server timestamps for `createdAt` and `updatedAt`. Payment and commission values must come from trusted server-side code; the payment pages do not create or update payment records.

## 9. Security summary

- Frontend routing is convenience only.
- Firestore rules enforce ownership and role access.
- Public reads are limited to approved tailors and public data.
- Users cannot change their own role, account status or approval status.
- Tailors cannot approve themselves.
- Admin access requires both `request.auth.token.admin == true` and `request.auth.token.role == "admin"`; only Firebase Admin SDK can set these trusted custom claims. Approval batches are validated atomically by Firestore rules.
- Payment and commission values must be written only from verified server-side code.

Run the approval-rule integration checks against local Auth and Firestore emulators:

```powershell
Set-Location ".\functions"
npm run test:admin-emulator
```

The test uses temporary emulator-only accounts and documents, then cleans them up. It does not write test records to the configured production project.

## 10. Stage 1 test checklist

- [ ] Firebase web configuration is entered.
- [ ] Email/password authentication is enabled.
- [ ] Firestore rules deploy successfully.
- [ ] Customer signup creates a `users` document.
- [ ] Customer login redirects to the customer dashboard.
- [ ] Tailor signup creates `users` and `tailors` documents.
- [ ] Tailor login redirects to verification while pending.
- [ ] Unauthorized routes redirect by role.
- [ ] Approved tailor profile appears on the public homepage.
- [ ] Mobile navigation opens and closes.
- [ ] Password reset sends a Firebase email.
- [ ] Logout signs the user out.

## 11. Remaining stages

- Stages 2–3: customer and tailor portal pages, discovery, measurements, bookings, quotations and service workflows are implemented.
- Stage 4: payment-provider orders and verification, commission accounting and payment tracking.
- Stage 5: admin portal pages, account management, reports and activity notifications are implemented; pagination remains a future improvement.
- Stage 6: emulator rule suites are available; production deployment and environment-specific verification remain.

## Role-based AI assistant

The customer, tailor, and admin portals share one assistant UI and a role-checked
Firebase callable function. Configure the backend API key as a Firebase secret,
then deploy the Cloud Functions:

```sh
firebase functions:secrets:set OPENAI_API_KEY
firebase deploy --only functions
```

The default model is `gpt-4o-mini`. The assistant checks the authenticated
Firebase account role on every request and stores chat history in a server-only
user subcollection. Private Firestore records are not sent to the AI provider;
authorized order, measurement, tailor payment, and admin aggregate summaries
are generated by the backend and returned without passing those records to the
AI provider. The provider only receives ordinary chat messages and filtered
conversation history. Messages containing detected contact details,
measurements, or credentials are rejected before provider submission, and users
are warned not to enter sensitive information.

Run the emulator authorization, privacy, and mocked-provider checks with:

```sh
npm --prefix functions run test:role-assistant-emulator
```
