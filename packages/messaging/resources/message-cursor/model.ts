import { createModel } from '@appweaver/data';
import { audit, channel } from '../model-util';

// Where the next read of a channel continues, also after a restart
export default createModel({
  name: 'MessageCursor',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    channel: { ...channel, unique: true },
    // The cursor of the driver, empty before the first read
    cursor: { type: 'string', maxLength: 1000, default: '' }
  }
});
