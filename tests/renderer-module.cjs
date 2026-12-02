'use strict';
const path = require('node:path');
const { pathToFileURL } = require('node:url');

module.exports = (name) => import(pathToFileURL(path.join(__dirname, '../src/renderer', name)).href);
