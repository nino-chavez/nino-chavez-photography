/**
 * Handing a prepared photo to the visitor's device.
 *
 * On a phone or tablet a browser download lands in a files folder, not with the person's photos.
 * The share sheet offers "Save Image" and the apps people send photos with, so it is used wherever
 * the browser can share an image file. Everywhere else the browser downloads the file.
 */

/** What became of the file. A share sheet reports that a choice was made, never which one. */
export type Handoff = 'downloaded' | 'shared' | 'cancelled' | 'needs-tap';

export interface Device {
	/** The main pointer is a finger. Desktop browsers can share files too, but there a download is expected. */
	touch: boolean;
	canShare?: (data: ShareData) => boolean;
	share?: (data: ShareData) => Promise<void>;
	download: (file: File) => void;
}

export function usesShareSheet(device: Device, file: File): boolean {
	try {
		return device.touch && !!device.share && !!device.canShare?.({ files: [file] });
	} catch {
		return false;
	}
}

/**
 * Browsers open the share sheet only shortly after a tap, and a large photo can take longer than
 * that to arrive. `needs-tap` means the file is ready and one more tap will open the sheet.
 */
export async function handOffPhoto(device: Device, file: File): Promise<Handoff> {
	if (usesShareSheet(device, file)) {
		try {
			// The file alone: with a title or text beside it, some share targets save the text instead.
			await device.share!({ files: [file] });
			return 'shared';
		} catch (cause) {
			const reason = cause instanceof Error ? cause.name : '';
			if (reason === 'AbortError') return 'cancelled';
			if (reason === 'NotAllowedError') return 'needs-tap';
			// The sheet itself failed; the download below still delivers the photo.
		}
	}
	device.download(file);
	return 'downloaded';
}

export function browserDevice(): Device {
	return {
		touch: matchMedia('(pointer: coarse)').matches,
		canShare: navigator.canShare?.bind(navigator),
		share: navigator.share?.bind(navigator),
		download(file) {
			const link = document.createElement('a');
			const objectUrl = URL.createObjectURL(file);
			link.href = objectUrl;
			link.download = file.name;
			document.body.appendChild(link);
			link.click();
			link.remove();
			URL.revokeObjectURL(objectUrl);
		}
	};
}
