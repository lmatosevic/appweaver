const { createModel } = require('../../../../factory/create-model');

exports.note = createModel({
  name: 'Note',
  scalars: { text: { type: 'string' } }
});

exports.currency = createModel({
  name: 'Currency',
  tenant: false,
  scalars: { code: { type: 'string' } }
});
