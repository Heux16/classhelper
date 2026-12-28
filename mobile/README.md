# ClassHelper Mobile (Expo / React Native)

Native Android (and iOS-ready) mobile app for **ClassHelper**, featuring:

- **4 Android Home-Screen Widgets** (`react-native-android-widget`):
  1. **Full Week Calendar** (Mon–Sun 7-day grid with classes, deadlines/exams, holidays, and crunch alerts)
  2. **Today's Classes** (rooms, times, and **1-tap Present / Absent** attendance directly on the home screen)
  3. **Next Deadlines** (overdue & upcoming assignments, exams, quizzes, and vivas)
  4. **75% Attendance Watch** (overall % + subject risk list with safe-to-miss / must-attend counts)
- **Offline Mode**: Cached timetable, calendar, deadlines, attendance summary, announcements, and materials, plus an automatic **offline attendance queue** that syncs once back online.
- **Native Android Push Notifications (FCM via Expo Push)** with dedicated channels for Deadlines, Morning Brief, and Evening Attendance Nudge.
- **Holiday Calendar OCR**: Snap a photo or pick an image from your gallery to extract holiday dates via Gemini Vision.

---

## Building Your Android `.apk` in the Cloud (EAS Build)

Custom Android widgets and FCM require an **EAS Development or Preview `.apk`** (they do not run inside Expo Go). No local Android Studio or JDK is required.

### 1. Deploy Backend Updates First

Make sure your updated `backend/` (Bearer auth, mobile OAuth callback, `/api/v1/push/mobile/register`, and `/api/v1/schedule/widget-summary`) is pushed to GitHub / deployed to Render (`https://classhelper-api.onrender.com`).

### 2. Sign in to Expo & Initialize EAS

```powershell
cd D:\classhelper\mobile
npx eas-cli login
npx eas-cli init
```

### 3. Enable Native Android Push (FCM) _(Optional but recommended)_

1. Create a free Firebase project at [console.firebase.google.com](https://console.firebase.google.com).
2. Add an Android app with package name **`com.classhelper.app`** and download **`google-services.json`** into `D:\classhelper\mobile\google-services.json` (git-ignored).
3. In Firebase Console → Project Settings → **Service accounts** → **Generate new private key**, then upload the JSON key to Expo:

   ```powershell
   npx eas-cli credentials -p android
   ```

   Choose **Push Notifications: Manage your FCM Service Account Key** and upload the service account JSON.

### 4. Build an Installable Android `.apk`

```powershell
cd D:\classhelper\mobile
npx eas-cli build -p android --profile preview
```

When the cloud build finishes (~5–10 min), EAS gives you a **QR code and `.apk` download link** to install directly on your Android phone.

### 5. Add the Home-Screen Widgets on Android

1. Open ClassHelper and sign in with your `.edu.in` Google account.
2. Long-press an empty spot on your Android home screen → **Widgets** → **ClassHelper**.
3. Drag **Full Week Calendar**, **Today's Classes**, **Next Deadlines**, or **75% Attendance** onto your home screen (all 4 are resizable!).

---

## Local Verification

```powershell
cd D:\classhelper\mobile
npx tsc --noEmit
```
