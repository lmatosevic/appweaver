const { defineModule } = require('@appweaver/common');

module.exports = defineModule({
  name: 'cycle-second',
  requires: ['cycle-first']
});
