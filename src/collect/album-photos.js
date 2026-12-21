'use strict';
const { extractPhotoUrls, nextPageInfo } = require('./album-media');

// 兼容转发：旧调用点只认这两个名字，实现已统一到 album-media。
module.exports = { extractPhotoUrls, nextPageInfo };
