# The tenants' app on an iPhone

The portal (jnrpro.co/portal) in a window of its own, without a location and with no code of the site inside: a change to the
site is in the app at once, and the app is built again only when something in this folder changes. The Android one is in `tenant/`.

- A page outside /portal (the privacy policy, a document) opens in Safari, so there is always a way back.
- Without internet `www/index.html` stands in, and tries again by itself.
- The page knows it is in the app (`fromStore` in `client/src/lib/tenantApp.js`): it does not offer to put itself on the home screen.

Push to the branch `staff-app`: GitHub builds this one and the staff's (`phone/ios`) on a Mac, opens both on a simulated iPhone,
and leaves what it said with the pictures on the branch `phone-build-iphone` (`.github/workflows/iphone.yml`).

To go on a real phone it still needs the company's membership at Apple, which signs it, and then TestFlight or the App Store.
Before the App Store: notifications that Apple itself delivers (a page inside an app gets none), which need a key of that membership.
