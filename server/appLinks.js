// What jnrpro.co says about the tenants' Android app (tenant/), at /.well-known/assetlinks.json: that an app of this name,
// signed with one of these keys, is ours. Only then does the phone show the portal in it without an address on top.
// The first is the office's own key (phone/sign.mjs). The Play Store signs what it hands out with a key of its own: the
// console shows it under App signing once the app is there, and it goes in this list too.
const SIGNED_BY = [
  '7A:8C:ED:D2:A3:21:B5:3E:9E:50:71:77:2D:BA:32:C1:B9:3B:7F:CF:77:AA:C0:76:AB:3B:95:E2:84:62:38:BE',
];
export const appLinks = [{
  relation: ['delegate_permission/common.handle_all_urls'],
  target: { namespace: 'android_app', package_name: 'co.jnrpro.tenant', sha256_cert_fingerprints: SIGNED_BY },
}];
