import assert from 'node:assert/strict';
import { test } from 'node:test';
import { handOffPhoto, type Device } from './save-photo';

const file = new File(['x'], 'photo_web.jpg', { type: 'image/jpeg' });

function phone(over: Partial<Device> = {}) {
	const calls: string[] = [];
	const device: Device = {
		touch: true,
		canShare: () => true,
		share: async (data) => { calls.push(`share ${data.files?.map((f) => f.name)} ${Object.keys(data)}`); },
		download: (f) => { calls.push(`download ${f.name}`); },
		...over
	};
	return { device, calls };
}
const failing = (name: string) => async () => { throw Object.assign(new Error(name), { name }); };

test('a phone that can share an image opens the share sheet with the file and nothing else', async () => {
	const { device, calls } = phone();
	assert.equal(await handOffPhoto(device, file), 'shared');
	assert.deepEqual(calls, ['share photo_web.jpg files']);
});

test('a computer, and a phone that cannot share files, download the photo', async () => {
	const unsupported: Array<Partial<Device>> = [
		{ touch: false }, { canShare: undefined }, { share: undefined }, { canShare: () => false },
		{ canShare: () => { throw new TypeError('no files'); } }
	];
	for (const over of unsupported) {
		const { device, calls } = phone(over);
		assert.equal(await handOffPhoto(device, file), 'downloaded');
		assert.deepEqual(calls, ['download photo_web.jpg']);
	}
});

test('closing the sheet is not an error and does not start a download', async () => {
	const { device, calls } = phone({ share: failing('AbortError') });
	assert.equal(await handOffPhoto(device, file), 'cancelled');
	assert.deepEqual(calls, []);
});

test('a tap that expired while the photo loaded asks for one more', async () => {
	const { device, calls } = phone({ share: failing('NotAllowedError') });
	assert.equal(await handOffPhoto(device, file), 'needs-tap');
	assert.deepEqual(calls, []);
});

test('a sheet that breaks falls back to the download', async () => {
	const { device, calls } = phone({ share: failing('DataError') });
	assert.equal(await handOffPhoto(device, file), 'downloaded');
	assert.deepEqual(calls, ['download photo_web.jpg']);
});
