import { configOverrides } from '@appweaver/common';
import { recordTelemetry, TelemetryRecorder } from '@appweaver/testing';
import { BlockchainNetwork } from '../../types';
import {
  countContractEvent,
  countTransaction,
  traceBlockchainCall
} from '../../utils/telemetry';

const network = { name: 'sepolia', driver: 'ethereum' } as BlockchainNetwork;

describe('blockchain telemetry', () => {
  let telemetry: TelemetryRecorder;

  beforeEach(() => {
    telemetry = recordTelemetry();
  });

  afterEach(async () => {
    await telemetry.stop();
    delete configOverrides.TELEMETRY_INSTRUMENTATIONS_BLOCKCHAIN;
  });

  describe('traceBlockchainCall', () => {
    test('runs the call in a client span and records its duration', async () => {
      await expect(
        traceBlockchainCall(network, 'getBalance', async () => 7n)
      ).resolves.toBe(7n);

      const attributes = {
        'appweaver.blockchain.network': 'sepolia',
        'appweaver.blockchain.driver': 'ethereum',
        'appweaver.blockchain.operation': 'getBalance'
      };
      expect(telemetry.span('blockchain getBalance').attributes).toEqual(
        attributes
      );
      const duration = await telemetry.metric(
        'appweaver.blockchain.call.duration'
      );
      expect(duration?.dataPoints[0].attributes).toEqual(attributes);
    });

    test('records the type of the error of a failed call', async () => {
      await expect(
        traceBlockchainCall(network, 'transfer', async () => {
          throw new RangeError('refused');
        })
      ).rejects.toThrow('refused');

      const duration = await telemetry.metric(
        'appweaver.blockchain.call.duration'
      );
      expect(duration?.dataPoints[0].attributes['error.type']).toBe(
        'RangeError'
      );
    });

    test('only runs the call with the instrumentation turned off', async () => {
      configOverrides.TELEMETRY_INSTRUMENTATIONS_BLOCKCHAIN = false;

      await expect(
        traceBlockchainCall(network, 'getBlock', async () => 'ok')
      ).resolves.toBe('ok');
      countTransaction('sepolia', 'submitted');
      countContractEvent('sepolia', 'transfers', 'received');

      expect(telemetry.spans()).toHaveLength(0);
      await expect(
        telemetry.metric('appweaver.blockchain.transactions')
      ).resolves.toBeUndefined();
      await expect(
        telemetry.metric('appweaver.blockchain.events')
      ).resolves.toBeUndefined();
    });
  });

  describe('countTransaction', () => {
    test('counts the transactions by their network and outcome', async () => {
      countTransaction('sepolia', 'submitted');
      countTransaction('sepolia', 'submitted');
      countTransaction('mainnet', 'rejected');

      const metric = await telemetry.metric(
        'appweaver.blockchain.transactions'
      );
      expect(
        metric?.dataPoints.map(({ attributes, value }) => [attributes, value])
      ).toEqual([
        [
          {
            'appweaver.blockchain.network': 'sepolia',
            'appweaver.blockchain.outcome': 'submitted'
          },
          2
        ],
        [
          {
            'appweaver.blockchain.network': 'mainnet',
            'appweaver.blockchain.outcome': 'rejected'
          },
          1
        ]
      ]);
    });
  });

  describe('countContractEvent', () => {
    test('counts the events by their listener and outcome', async () => {
      countContractEvent('sepolia', 'transfers', 'processed');

      const metric = await telemetry.metric('appweaver.blockchain.events');
      expect(metric?.dataPoints[0].attributes).toEqual({
        'appweaver.blockchain.network': 'sepolia',
        'appweaver.blockchain.listener': 'transfers',
        'appweaver.blockchain.outcome': 'processed'
      });
      expect(metric?.dataPoints[0].value).toBe(1);
    });
  });
});
