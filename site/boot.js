/*
 * Загружает config.js в обход кэша браузера и GitHub Pages (Cache-Control max-age=600),
 * затем запускает приложение. Так после смены адреса backend сайт сразу видит новый API.
 */
(function () {
  var query = '?v=' + Date.now();

  function loadApp() {
    var app = document.createElement('script');
    app.type = 'module';
    app.src = './app.js' + query;
    document.head.appendChild(app);
  }

  var config = document.createElement('script');
  config.src = './config.js' + query;
  config.onload = loadApp;
  config.onerror = loadApp;
  document.head.appendChild(config);
})();
