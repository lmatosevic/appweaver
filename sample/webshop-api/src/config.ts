import { Type } from 'typebox';
import { defineConfig } from '@appweaver/common';

/** The config of the shop, read from `config.shop` and the `SHOP_*` variables. */
export const shopConfig = defineConfig('shop', {
  /**
   * The address the customers pay their orders in USDC to. It only receives, so
   * its key is never on the server. Set in the `dev` and `test` environments
   * only, to an address of the `mock` network.
   */
  USDC_RECEIVER: Type.String({ pattern: '^0x[0-9a-fA-F]{40}$' }),
  /**
   * The price of one euro in USDC an order is quoted at. Fixed in the sample:
   * a shop reads it from a price feed when it quotes. Default: `'1.1'`.
   */
  USDC_PER_EUR: Type.String({ default: '1.1', pattern: '^\\d+(\\.\\d{1,6})?$' })
});
