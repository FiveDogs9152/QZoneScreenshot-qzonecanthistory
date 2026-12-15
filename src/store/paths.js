'use strict';
const path = require('path');
const { yearOf, dateStamp } = require('../util/time');

const feedRoot   = (out, iso) => path.join(out, String(yearOf(iso)), 'feed');
const feedDir    = (out, iso, feedId) => path.join(feedRoot(out, iso), feedId);
const cardShot   = (out, iso, id) => path.join(feedDir(out, iso, id), 'card.png');
const detailShot = (out, iso, id) => path.join(feedDir(out, iso, id), 'detail.png');
const metaFile   = (out, iso, id) => path.join(feedDir(out, iso, id), 'meta.json');
const imgsDir    = (out, iso, id) => path.join(feedDir(out, iso, id), 'imgs');
const posterImg  = (out, iso, id) => path.join(imgsDir(out, iso, id), 'poster.jpg');
const fullpage   = (out, iso, part) => path.join(
  feedRoot(out, iso), 'fullpage', `${dateStamp(iso)}-part-${String(part).padStart(3, '0')}.png`);
const albumRoot  = (out, iso) => path.join(out, String(yearOf(iso)), 'album');
const albumDir   = (out, iso, albumId) => path.join(albumRoot(out, iso), albumId);
const boardDir   = (out, iso, boardId) => path.join(out, String(yearOf(iso)), 'board', boardId);

module.exports = {
  feedRoot, feedDir, cardShot, detailShot, metaFile, imgsDir, posterImg,
  fullpage, albumRoot, albumDir, boardDir,
};
