const { defineModule } = require('@appweaver/common');

module.exports = defineModule({
  name: 'cycle-first',
  requires: ['cycle-second']
});
