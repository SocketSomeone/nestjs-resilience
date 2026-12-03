import { defer, lastValueFrom, Observable, of } from 'rxjs';
import { delay } from 'rxjs/operators';

import { CacheStrategy, ResilienceStatesManager } from '../../src/index.js';

describe('CacheStrategy', () => {
	let strategy: CacheStrategy;

	beforeEach(() => {
		strategy = new CacheStrategy();
		new ResilienceStatesManager();
	});

	it('should cache the new value', () => {
		const newValue = 'new value';

		const observable = strategy.process(of(newValue).pipe(delay(100)), null!, 'test');

		return new Promise<void>(resolve => {
			observable.subscribe(value => {
				expect(value).toEqual(newValue);
				resolve();
			});
		});
	});

	it.each([0, false, '', null])('should reuse cached falsy value %j', async value => {
		const run = vi.fn<() => Observable<typeof value>>(() => of(value));

		for (let i = 0; i < 2; i++) {
			const result = await lastValueFrom(strategy.process(defer(run), null!, 'falsy'));
			expect(result).toBe(value);
		}

		expect(run).toHaveBeenCalledTimes(1);
	});
});
