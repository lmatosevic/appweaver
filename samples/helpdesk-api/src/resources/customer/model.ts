import { createModel } from '@appweaver/data';

/**
 * Whoever asked for help. Customers hold no account, they are matched by their
 * email whenever a ticket comes in.
 */
export default createModel({
  name: 'Customer',
  scalars: {
    email: {
      type: 'string',
      unique: true,
      format: 'email',
      maxLength: 255,
      example: 'jennifer@acme.example.com'
    },
    name: {
      type: 'string',
      minLength: 1,
      maxLength: 150,
      example: 'Jennifer Walsh'
    },
    // In the E.164 format, texted about the tickets of the customer when set
    phone: {
      type: 'string',
      required: false,
      maxLength: 20,
      pattern: '^\\+[1-9][0-9]{6,14}$',
      example: '+15005550006'
    },
    company: {
      type: 'string',
      required: false,
      maxLength: 150,
      example: 'Acme Inc.'
    },
    vip: {
      type: 'boolean',
      default: false
    }
  },
  relations: {
    tickets: {
      model: 'Ticket',
      type: 'oneToMany',
      mappedBy: 'customer',
      required: false,
      input: {
        type: 'none'
      },
      output: {
        type: 'none',
        count: true
      }
    }
  }
});
