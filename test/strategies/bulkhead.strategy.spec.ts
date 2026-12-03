import {
	defer,
	lastValueFrom,
	NEVER,
	Observable,
	of,
	retry,
	take,
	throwError,
	timeout
} from 'rxjs';
import { delay } from 'rxjs/operators';

import { BulkheadOptions, BulkheadRejectedException, BulkheadStrategy } from '../../src/index.js';

describe('Bulkhead Strategy', () => {
	let bulkhead: BulkheadStrategy;
	const options: BulkheadOptions = { maxConcurrent: 2, maxQueue: 2 };

	beforeEach(() => {
		bulkhead = new BulkheadStrategy(options);
	});

	describe('constructor', () => {
		it('should create an instance of BulkheadStrategy', () => {
			expect(bulkhead).toBeInstanceOf(BulkheadStrategy);
		});

		it('should set the default options if none are provided', () => {
			const defaultBulkhead = new BulkheadStrategy();
			expect(defaultBulkhead['options']).toEqual({ maxConcurrent: 1, maxQueue: 1 });
		});

		it('should set the options passed in the constructor', () => {
			expect(bulkhead['options']).toEqual(options);
		});
	});

	describe('process', () => {
		it('should allow an observable to execute if there is room in the concurrency slots', () => {
			const observable = of('test').pipe(take(1));

			return new Promise<void>(resolve => {
				bulkhead.process(observable).subscribe(value => {
					expect(value).toEqual('test');
					resolve();
				});
			});
		});

		it('should enqueue an observable if there is no room in the concurrency slots but there is room in the queue slots', () => {
			const observable1 = of('test1').pipe(take(1));
			const observable2 = of('test2').pipe(take(1));
			const observable3 = of('test3').pipe(take(1));

			return new Promise<void>(resolve => {
				bulkhead.process(observable1).subscribe(value => {
					expect(value).toEqual('test1');

					bulkhead.process(observable2).subscribe(value => {
						expect(value).toEqual('test2');

						bulkhead.process(observable3).subscribe(value => {
							expect(value).toEqual('test3');
							resolve();
						});

						expect(bulkhead['queue'].length).toEqual(1);
					});

					expect(bulkhead['queue'].length).toEqual(0);
				});
			});
		});

		it('should throw a BulkheadRejectedException if there is no room in the concurrency slots or the queue slots', () => {
			const observable1 = of('test1').pipe(take(1));
			const observable2 = of('test2').pipe(take(1));
			const observable3 = of('test3').pipe(take(1));
			const observable4 = of('test4').pipe(take(1));

			bulkhead.process(observable1).subscribe();
			bulkhead.process(observable2).subscribe();

			expect(() => bulkhead.process(observable3)).not.toThrow();

			bulkhead.process(observable4).subscribe({
				error: err => {
					expect(err).toBeInstanceOf(BulkheadRejectedException);
				}
			});
		});
	});

	describe('with other strategies', () => {
		const single = () => new BulkheadStrategy({ maxConcurrent: 1, maxQueue: 1 });

		it('should keep the concurrency limit after retries', async () => {
			const strategy = single();
			const failing = strategy.process(throwError(() => new Error('Test')));

			await expect(lastValueFrom(failing.pipe(retry(3)))).rejects.toThrow('Test');
			expect(strategy.executionSlots).toBe(1);
		});

		it('should be able to retry a queued call', async () => {
			const strategy = single();
			let calls = 0;

			const active = lastValueFrom(strategy.process(of('active').pipe(delay(20))));
			const queued = strategy.process(
				defer(() => (++calls === 1 ? throwError(() => new Error('Test')) : of('queued')))
			);

			await expect(lastValueFrom(queued.pipe(retry(1), timeout(200)))).resolves.toBe(
				'queued'
			);
			await expect(active).resolves.toBe('active');
		});

		it('should not run a queued call after its caller has left', () => {
			const strategy = single();
			const run = vi.fn<() => Observable<string>>(() => of('queued'));

			const active = strategy.process(NEVER).subscribe();
			strategy.process(defer(run)).subscribe().unsubscribe();
			expect(strategy.queueSlots).toBe(1);

			active.unsubscribe();
			expect(run).not.toHaveBeenCalled();
			expect(strategy.executionSlots).toBe(1);
		});
	});
});
