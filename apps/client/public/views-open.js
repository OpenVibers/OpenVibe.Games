/*
 * OpenVibe.Games: a page that stands for one public item says so with data-ov-view-open="service:kind:id" (a creator
 * world's page: games:world:<id>), and this tells OpenVibe.Media it was opened, once per page load, through
 * openvibe-shared's ov-views.js (loaded before this file; OpenVibeViews.open keeps the visible time itself). A page
 * without the mark, or a malformed one, sends nothing.
 */
;(function () {
  'use strict'
  if (window.__ovgViewOpened) return
  var el = document.querySelector('[data-ov-view-open]')
  var raw = (el && el.getAttribute('data-ov-view-open')) || ''
  var m = /^([a-z][a-z0-9-]{1,39}):([a-z][a-z0-9_]{1,39}):([A-Za-z0-9_-]{1,200})$/.exec(raw)
  var views = window.OpenVibeViews
  if (!m || !views || typeof views.open !== 'function') return
  window.__ovgViewOpened = raw
  views.open({ service: m[1], kind: m[2], id: m[3] })
})()
