// window.HomebotNative, for Homebot's own top page only. MainActivity runs this before the page's scripts, on Homebot's
// addresses, and adds the key: (function ...)('key'). A frame, such as a previewed page, gets neither.
(function (key) {
  var app = window.HomebotBridge;
  if (window !== window.top || !app) return;
  window.HomebotNative = {
    version: function () { return app.version(key); },
    setVolumeScroll: function (on) { app.setVolumeScroll(key, on); },
    canNotify: function () { return app.canNotify(key); },
    askNotify: function () { app.askNotify(key); },
    notify: function (title, body, tag, url) { app.notifyAs(key, 'finished', title, body, tag, url || null); },
    notifyAs: function (kind, title, body, tag, url) { app.notifyAs(key, kind, title, body, tag, url || null); },
    watch: function (on, off) { app.watch(key, on, off); },
    noticed: function (id) { return app.noticed(key, id); },
  };
})
