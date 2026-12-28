/* Screve — see ../../shared/sw-core.js for the caching strategy.
 * Bump the version below whenever this tool's files change, otherwise
 * installed copies keep serving the old build from cache.
 *
 * The scripts and the style are asked for with ?fresh=1: they depend on each
 * other, so a page must never get a new one beside an old one. */
self.SW_CACHE = 'screve-v1';
self.SW_ASSETS = [
  './',
  './index.html',
  './style.css?fresh=1',
  './core.js?fresh=1',
  './readers.js?fresh=1',
  './review.js?fresh=1',
  './i18n.js?fresh=1',
  './app.js?fresh=1',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png'
];
importScripts('../../shared/sw-core.js');
