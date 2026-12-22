# The staff's phone app

JNRPro in a window of its own, for the people who work at the properties. The pages are jnrpro.co itself, so a change to the
site is in the app at once; the app is built again only when something in this folder changes.

- **Android** (`android/`): the phone says where it is with the app closed or the screen locked, and rings for new jobs.
  Staff install it from jnrpro.co/phone.html. There is no store.
  When Android ends the app it comes back by itself (`Watch.java`); without "Allow all the time" the phone asks for a tap.
- **iPhone** (`ios/`): builds, but nobody can install it without Apple's paid membership. Until then an iPhone sends its
  place with the free app Traccar Client (`client/src/components/GetStaffApp.jsx`, `/api/phone/place`).

## A new Android version

1. Push to the branch `staff-app`. GitHub builds the app and tries it on three emulated phones (`.github/workflows/phone.yml`,
   `trial/run.sh`). What comes out is on the branch `phone-build`: `result.txt`, a folder of each trial, and
   `jnrpro-unsigned.apk`.
2. Sign it on the office's computer, with the folder that has `key.pem` and `cert.pem`:
   `node phone/sign.mjs jnrpro-unsigned.apk server/app/jnrpro.apk "<that folder>"`
3. Commit `server/app/jnrpro.apk` and deploy.

The key is not in this repository and must never be. A phone takes an update only when it is signed with the same key.
Phones do not update by themselves: staff open jnrpro.co/phone.html and install it again, over the one they have.
