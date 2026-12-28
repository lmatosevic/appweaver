import { createPolicy } from '@appweaver/data';

// Anyone follows the lines submitted through the public route. The lines of the
// emails and of the inbox file are private, read by a signed-in user only
export default createPolicy({
  modelName: 'Entry',
  readRestrictions: (user) => (user ? {} : { source: 'Api' })
});
