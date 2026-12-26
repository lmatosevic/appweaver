import { createModel } from '@appweaver/data';
import { audit, channel, TEXT_LENGTH } from '../model-util';

// Where the next read of a channel continues, also after a restart
export default createModel({
  name: 'MessageCursor',
  id: { type: 'string', generator: 'uuid(7)' },
  audit,
  scalars: {
    channel: { ...channel, unique: true },
    // The cursor of the driver, empty before the first read. A driver may name every message of one second in it, so
    // it is in the text type of the database, and without a default, which MySQL gives no text column
    cursor: { type: 'string', maxLength: TEXT_LENGTH }
  }
});
