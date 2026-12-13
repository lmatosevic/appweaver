const { createModel } = require('../../../../factory/create-model');

exports.memo = createModel({
  name: 'Memo',
  scalars: { text: { type: 'string' } }
});
