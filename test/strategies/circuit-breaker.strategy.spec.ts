import { defer, lastValueFrom, Observable, of, throwError, timer } from 'rxjs';
import { switchMap } from 'rxjs/operators';
import { Keyv } from 'keyv';

import {
	CircuitBreakerStatus,
	CircuitBreakerStrategy,
	ResilienceStatesManager
} from '../../src/index.js';

describe('CircuitBreakerStrategy', () => {
	let statesManager: ResilienceStatesManager, strategy: CircuitBreakerStrategy;

	beforeEach(() => {
		strategy = new CircuitBreakerStrategy({
			requestVolumeThreshold: 1,
			sleepWindowInMilliseconds: 1000,
			fallback: () => 'fallback'
		});

		statesManager = new ResilienceStatesManager();
	});

	afterEach(async () => {
		await statesManager.reset();
	});

	const isState = (status: CircuitBreakerStatus) => {
		const key = [strategy['name'], null].join('/');
		return statesManager
			.get<any>(key)
			.then(state => state.status === status)
			.catch(() => false);
	};

	const isOpen = () => isState(CircuitBreakerStatus.Open);
	const isClosed = () => isState(CircuitBreakerStatus.Closed);

	it('should be able to create an instance', () => {
		expect(strategy).toBeTruthy();
	});

	it('should short-circuit', async () => {
		const observable = throwError(new Error('test'));

		await expect(strategy.process(observable, null!).toPromise()).resolves.toEqual('fallback');
		await expect(isOpen()).resolves.toBeTruthy();
	});

	it('should reset after sleepWindowInMilliseconds', async () => {
		const observable = throwError(new Error('test'));

		await expect(strategy.process(observable, null!).toPromise()).resolves.toEqual('fallback');
		await expect(isOpen()).resolves.toBeTruthy();

		await new Promise(resolve => setTimeout(resolve, 1000));

		await expect(strategy.process(of(1), null!).toPromise()).resolves.toEqual(1);
		await expect(isClosed()).resolves.toBeTruthy();
	});

	it('should not short-circuit', async () => {
		const observable = of(1);

		await expect(strategy.process(observable, null!).toPromise()).resolves.toEqual(1);
		await expect(isClosed()).resolves.toBeTruthy();
	});

	describe('state', () => {
		const fail = () => throwError(() => new Error('test'));
		const create = (sleepWindowInMilliseconds = 5000) =>
			new CircuitBreakerStrategy({
				requestVolumeThreshold: 5,
				errorThresholdPercentage: 50,
				sleepWindowInMilliseconds
			});
		const call = (breaker: CircuitBreakerStrategy, run: () => Observable<any>) =>
			lastValueFrom(breaker.process(defer(run), null!)).catch(() => undefined);

		it('should open when the last request of the window succeeds', async () => {
			const breaker = create();
			let calls = 0;

			for (let i = 0; i < 10; i++) {
				await call(breaker, () => (++calls % 5 === 0 ? of(1) : fail()));
			}

			expect(calls).toBe(5);
		});

		it('should let a single request through when half-open', async () => {
			const breaker = create(50);
			for (let i = 0; i < 5; i++) {
				await call(breaker, fail);
			}
			await new Promise(resolve => setTimeout(resolve, 70));

			const run = vi.fn<() => Observable<any>>(() => timer(20));
			await Promise.all(Array.from({ length: 10 }, () => call(breaker, run)));
			expect(run).toHaveBeenCalledTimes(1);

			await call(breaker, run);
			expect(run).toHaveBeenCalledTimes(2);
		});

		it('should probe again when the half-open request never settles', async () => {
			const breaker = create(50);
			for (let i = 0; i < 5; i++) {
				await call(breaker, fail);
			}
			await new Promise(resolve => setTimeout(resolve, 70));

			const abandoned = breaker.process(new Observable(), null!).subscribe();
			await new Promise(resolve => setTimeout(resolve, 10));
			abandoned.unsubscribe();
			await new Promise(resolve => setTimeout(resolve, 70));

			await expect(call(breaker, () => of('ok'))).resolves.toBe('ok');
		});

		it('should count overlapping failures with a remote store', async () => {
			const data = new Map<string, string>();
			const wait = () => new Promise(resolve => setTimeout(resolve, 1));
			const store = {
				get: async (key: string) => (await wait(), data.get(key)),
				set: async (key: string, value: string) => (await wait(), data.set(key, value)),
				delete: async (key: string) => data.delete(key),
				clear: async () => data.clear()
			};
			statesManager = new ResilienceStatesManager({ stores: [new Keyv({ store })] });

			const breaker = create();
			const run = vi.fn<() => Observable<any>>(() => timer(50).pipe(switchMap(fail)));

			for (let i = 0; i < 4; i++) {
				await Promise.all(
					Array.from({ length: 5 }, async (_, index) => {
						await new Promise(resolve => setTimeout(resolve, index * 5));
						return call(breaker, run);
					})
				);
			}

			expect(run).toHaveBeenCalledTimes(5);
		});
	});
});
