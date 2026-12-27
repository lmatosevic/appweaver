import { createAuthModel } from '@appweaver/data';

export default createAuthModel({
  name: 'User',
  scalars: {
    email: { type: 'string', unique: true, format: 'email', maxLength: 255 }
  }
});
