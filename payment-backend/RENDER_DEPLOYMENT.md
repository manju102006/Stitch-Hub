# Deploy StitchHub payments to Render

This deploys the existing Express payment API in `payment-backend/`. It keeps Firebase Authentication, Firestore, Razorpay order creation, payment verification, and signed webhooks. It does not deploy a second payment backend.

## 1. Push the project to GitHub

Commit and push the StitchHub project to a private or public GitHub repository. Do not commit `.env`, service-account JSON files, Razorpay secrets, or credential backups. The repository ignore files exclude these.

## 2. Connect GitHub to Render

1. Sign in to [Render](https://render.com/).
2. Select **New +** → **Web Service**.
3. Connect GitHub and choose the StitchHub repository.

## 3. Configure the Web Service

Set these service options:

| Render setting | Value |
| --- | --- |
| Name | `stitchhub-payments` (or your preferred name) |
| Runtime | **Node** |
| Root Directory | `payment-backend` |
| Build Command | `npm install` |
| Start Command | `npm start` |
| Health Check Path | `/health` |

Use the public Web Service URL Render assigns, for example `https://YOUR-RENDER-SERVICE.onrender.com`. Render supplies `PORT` automatically; do not set it to `3001` in production.

## 4. Add the Firebase service-account Secret File

Create a service account in the Firebase project's Google Cloud IAM settings with only the permissions the payment API needs to verify Firebase ID tokens and access the existing Firestore payment and booking data. Download its JSON key securely.

In the Render service, open **Environment** → **Secret Files** and add a file:

- **Filename:** `/etc/secrets/service-account.json`
- **Contents:** the complete JSON from the service-account key file

Do not upload this JSON to GitHub or include it in frontend files. Configure the matching environment variable below so Firebase Admin uses this Secret File.

## 5. Add Render environment variables

In **Environment** → **Environment Variables**, add:

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `FIREBASE_PROJECT_ID` | `stitch-hub-7890a` |
| `GOOGLE_APPLICATION_CREDENTIALS` | `/etc/secrets/service-account.json` |
| `RAZORPAY_KEY_ID` | Your Razorpay **Test Mode** Key ID (`rzp_test_...`) |
| `RAZORPAY_KEY_SECRET` | Your Razorpay **Test Mode** Key Secret |
| `RAZORPAY_WEBHOOK_SECRET` | The signing secret you will configure for the webhook |
| `CLIENT_ORIGINS` | Your exact frontend origin(s), comma-separated, e.g. `https://your-project.web.app,https://www.example.com` |

Enter origins without a trailing slash. Include every Firebase Hosting or custom domain that serves the customer pages. Production origins must use HTTPS. Do not set `PORT`; Render provides it.

## 6. Configure Razorpay Test Mode

In the Razorpay Dashboard, enable **Test Mode** and copy the Test Mode Key ID and Key Secret into the Render environment variables. Never put the Key Secret in frontend JavaScript or HTML. Enable automatic capture for Test Mode; this API intentionally does not mark authorized-but-uncaptured payments as paid.

## 7. Deploy and check health

Select **Create Web Service** (or **Manual Deploy** → **Deploy latest commit**). Wait for the Render deploy to finish, then open:

```text
https://YOUR-RENDER-SERVICE.onrender.com/health
```

The expected response is:

```json
{"status":"ok"}
```

If startup fails, check Render's deploy logs for missing environment variables, an invalid project ID, an unreadable Secret File, a service-account project mismatch, or an invalid `CLIENT_ORIGINS` value. The backend does not log credential contents.

## 8. Set the shared frontend API URL

Edit [`../js/payment-api-config.js`](../js/payment-api-config.js) once and replace `https://YOUR-RENDER-SERVICE.onrender.com` with the actual Render service URL. Local pages continue to use `http://127.0.0.1:3001`. Commit and deploy the frontend change to Firebase Hosting.

## 9. Configure the Razorpay webhook

In the Razorpay Dashboard, create a **Test Mode** webhook with this URL:

```text
https://YOUR-RENDER-SERVICE.onrender.com/api/payments/webhook
```

Subscribe to `payment.captured` and `payment.failed`. Use the same webhook signing secret as `RAZORPAY_WEBHOOK_SECRET` in Render. The backend validates the signature against the unmodified raw request body and safely ignores duplicate event IDs.

The repository also has a Firebase Cloud Functions webhook. Configure only one webhook destination for the same payment event flow; do not send the same events to both destinations.

## 10. Run a Test Mode end-to-end check

Use a test customer account and an accepted quotation in a non-production test environment. Confirm that:

1. The customer is signed in and the browser obtains a Firebase ID token.
2. Checkout creates a Razorpay Test Mode order through the Render API.
3. A captured Test Mode payment is verified by the backend and updates the existing booking/payment records.
4. A declined or dismissed checkout leaves the booking unpaid.
5. The Render logs show no credential values.

Do not use Live Mode or make a live payment during testing. The repository's automated backend tests use a Firestore emulator and a mocked Razorpay provider; they do not initiate a payment.
