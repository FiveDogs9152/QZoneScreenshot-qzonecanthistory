'use strict';
const SEL = require('./sets/desktop.json');

const feed = () => SEL.feed;
const album = () => SEL.album;
const board = () => SEL.board;

function itemSelector(feedId) {
  return SEL.feed.itemTid.replace('%s', feedId);
}

/** 统计关键选择器命中数，用于「结构是否改版」自检 */
async function hitCounts(frame) {
  return frame.evaluate((sel) => {
    const n = (s) => { try { return document.querySelectorAll(s).length; } catch (_) { return -1; } };
    return {
      item: n(sel.item),
      content: n(sel.content),
      timeLink: n(sel.timeLink),
      device: n(sel.device),
      expand: n(sel.expand),
      images: n(sel.images),
    };
  }, SEL.feed);
}

module.exports = { feed, album, board, itemSelector, hitCounts, SEL };
