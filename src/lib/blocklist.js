'use strict';
/**
 * Built-in curated tracker/ad domain blocklist (subresource requests).
 * This is a starter list of well-known advertising, analytics and tracking
 * endpoints. Users can extend it with the one-click EasyList fetch in
 * Settings. Blocking is by domain suffix (see hostMatchesBlocklist).
 */
module.exports = [
  // Google ads / analytics
  'doubleclick.net', 'googlesyndication.com', 'googleadservices.com', 'google-analytics.com',
  'googletagmanager.com', 'googletagservices.com', 'adservice.google.com', 'pagead2.googlesyndication.com',
  'stats.g.doubleclick.net', 'googleads.g.doubleclick.net',
  // Meta / social trackers
  'connect.facebook.net', 'graph.facebook.com', 'pixel.facebook.com', 'analytics.twitter.com',
  'ads-twitter.com', 'static.ads-twitter.com', 'snap.licdn.com', 'px.ads.linkedin.com',
  'analytics.tiktok.com', 'business-api.tiktok.com', 'tr.snapchat.com', 'sc-static.net',
  'ct.pinterest.com', 's.pinimg.com', 'ads.pinterest.com',
  // Amazon / Microsoft ads
  'amazon-adsystem.com', 'aax.amazon-adsystem.com', 'bat.bing.com', 'ads.microsoft.com',
  // Ad networks / exchanges
  'adnxs.com', 'adsrvr.org', 'rubiconproject.com', 'pubmatic.com', 'openx.net', 'casalemedia.com',
  'smartadserver.com', 'criteo.com', 'criteo.net', 'taboola.com', 'outbrain.com', 'mgid.com',
  'revcontent.com', 'zedo.com', 'adroll.com', 'quantserve.com', 'scorecardresearch.com',
  'moatads.com', 'adsafeprotected.com', 'doubleverify.com', 'iasds01.com',
  'bidswitch.net', 'indexww.com', 'sharethrough.com', '33across.com', 'gumgum.com', 'triplelift.com',
  'sovrn.com', 'lijit.com', 'media.net', 'infolinks.com', 'propellerads.com', 'popads.net',
  'adsterra.com', 'exoclick.com', 'juicyads.com', 'trafficjunky.net',
  // Analytics / session replay / fingerprinting
  'hotjar.com', 'fullstory.com', 'mouseflow.com', 'clarity.ms', 'mixpanel.com', 'segment.io',
  'segment.com', 'amplitude.com', 'heapanalytics.com', 'logrocket.io', 'smartlook.com',
  'crazyegg.com', 'optimizely.com', 'vwo.com', 'abtasty.com', 'kissmetrics.com', 'chartbeat.com',
  'parsely.com', 'newrelic.com', 'nr-data.net', 'sentry.io', 'bugsnag.com', 'rollbar.com',
  'fingerprintjs.com', 'fpjs.io', 'iovation.com', 'threatmetrix.com', 'perimeterx.net', 'px-cloud.net',
  // Data brokers / identity
  'bluekai.com', 'demdex.net', 'krxd.net', 'exelator.com', 'tapad.com', 'liveramp.com',
  'rlcdn.com', 'agkn.com', 'mathtag.com', 'bidr.io', 'contextweb.com', 'turn.com',
  // Misc trackers
  'yandex.ru', 'mc.yandex.ru', 'counter.yadro.ru', 'statcounter.com', 'histats.com',
  'whos.amung.us', 'addthis.com', 'sharethis.com', 'disqus.com', 'disquscdn.com',
  'onesignal.com', 'pushwoosh.com', 'intercom.io', 'drift.com', 'crisp.chat',
  'tawk.to', 'livechatinc.com', 'zopim.com', 'hubspot.com', 'hs-scripts.com', 'marketo.net',
  'mktoresp.com', 'pardot.com', 'eloqua.com', 'salesforce.com', 'adobedtm.com', 'omtrdc.net',
  '2o7.net', 'everesttech.net', 'eyeota.net', 'lotame.com', 'crwdcntrl.net', 'adsymptotic.com',
  'serving-sys.com', 'flashtalking.com', 'sizmek.com', 'adform.net', 'weborama.com',
  'teads.tv', 'spotxchange.com', 'spotx.tv', 'springserve.com', 'stickyadstv.com',
  'freewheel.tv', 'innovid.com', 'extreme-dm.com', 'imrworldwide.com', 'nielsen.com',
  'comscore.com', 'quantcast.com', 'addthisedge.com', 'viglink.com', 'skimresources.com',
  'branch.io', 'app.link', 'appsflyer.com', 'adjust.com', 'kochava.com', 'singular.net',
  'unityads.unity3d.com', 'applovin.com', 'vungle.com', 'ironsrc.com', 'chartboost.com',
];
