(function () {
    'use strict';

    const { setBadge, setAction } = window.ToolUi;
    const { bind, describe, localError, message, number } = window.ToolI18n;
    const MAX_FILES = 10;
    const ACCEPTED_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

    const elements = {
        batchUploadButton: document.getElementById('batchUploadButton'),
        browserHelp: document.getElementById('browserHelp'),
        captureButton: document.getElementById('captureButton'),
        clearButton: document.getElementById('clearButton'),
        dropZone: document.getElementById('dropZone'),
        emptyState: document.getElementById('emptyState'),
        fileInput: document.getElementById('fileInput'),
        folderHelp: document.getElementById('folderHelp'),
        folderName: document.getElementById('folderName'),
        folderPicker: document.getElementById('folderPicker'),
        heroCount: document.getElementById('heroCount'),
        imageList: document.getElementById('imageList'),
        prefixInput: document.getElementById('prefixInput'),
        progress: document.getElementById('progress'),
        progressBar: document.getElementById('progressBar'),
        progressPercent: document.getElementById('progressPercent'),
        progressText: document.getElementById('progressText'),
        singleUploadButton: document.getElementById('singleUploadButton'),
        subfolderInput: document.getElementById('subfolderInput'),
        toastRegion: document.getElementById('toastRegion'),
        totalSize: document.getElementById('totalSize'),
    };

    const state = {
        directoryHandle: null,
        files: [],
        inputMode: 'batch',
        processing: false,
    };

    const supportsDirectoryPicker = typeof window.showDirectoryPicker === 'function';

    function createId() {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
            return window.crypto.randomUUID();
        }

        return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    }

    function formatBytes(bytes) {
        if (!bytes) return '0 B';

        const units = ['B', 'KB', 'MB', 'GB'];
        const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
        const value = bytes / (1024 ** index);

        return `${number(value, { maximumFractionDigits: value >= 10 || index === 0 ? 0 : 1 })} ${units[index]}`;
    }

    function timestamp() {
        const now = new Date();
        const pad = (value, length = 2) => String(value).padStart(length, '0');

        return [
            now.getFullYear(),
            pad(now.getMonth() + 1),
            pad(now.getDate()),
            '_',
            pad(now.getHours()),
            pad(now.getMinutes()),
            pad(now.getSeconds()),
            pad(now.getMilliseconds(), 3),
        ].join('');
    }

    function sanitizeName(value, fallback) {
        const safeName = String(value || '')
            .normalize('NFKD')
            .replace(/[<>:"/\\|?*\u0000-\u001F]/g, '-')
            .replace(/\s+/g, '-')
            .replace(/-+/g, '-')
            .replace(/^[-.]+|[-.]+$/g, '')
            .slice(0, 60);

        return safeName || fallback;
    }

    function fileExtension(file) {
        const original = file.name.includes('.') ? file.name.split('.').pop().toLowerCase() : '';
        const allowed = {
            'image/jpeg': ['jpg', 'jpeg'],
            'image/png': ['png'],
            'image/webp': ['webp'],
        };

        if ((allowed[file.type] || []).includes(original)) return original;
        if (file.type === 'image/png') return 'png';
        if (file.type === 'image/webp') return 'webp';
        return 'jpg';
    }

    function outputName(item, index, batchTimestamp) {
        const prefix = sanitizeName(elements.prefixInput.value, 'capture');
        const sequence = String(index + 1).padStart(2, '0');
        return `${prefix}_${batchTimestamp}_${sequence}.${fileExtension(item.file)}`;
    }

    function toast(title, message, isError = false) {
        window.ToolUi.toast(elements.toastRegion, title, message, isError);
    }

    function openFilePicker(mode) {
        if (state.processing || state.files.length >= MAX_FILES) return;

        state.inputMode = mode;
        elements.fileInput.multiple = mode === 'batch';
        elements.fileInput.value = '';
        elements.fileInput.click();
    }

    function imageDimensions(url) {
        return new Promise((resolve, reject) => {
            const image = new Image();
            image.decoding = 'async';
            image.onload = () => resolve({ height: image.naturalHeight, width: image.naturalWidth });
            image.onerror = () => reject(localError('capture.decodeError'));
            image.src = url;
        });
    }

    async function addFiles(fileList, mode) {
        if (state.processing) return;

        const incoming = Array.from(fileList || []);
        if (!incoming.length) return;

        const candidates = mode === 'single' ? incoming.slice(0, 1) : incoming;
        const valid = candidates.filter((file) => ACCEPTED_TYPES.has(file.type));
        const invalidCount = candidates.length - valid.length;
        const available = Math.max(MAX_FILES - state.files.length, 0);
        const accepted = valid.slice(0, available);
        const overflowCount = valid.length - accepted.length;

        if (invalidCount) {
            toast(message('capture.unsupported'), message('capture.skipped', { count: () => number(invalidCount) }), true);
        }

        if (overflowCount) {
            toast(message('capture.max'), message('capture.overflow', { count: () => number(overflowCount) }), true);
        }

        for (const file of accepted) {
            const previewUrl = URL.createObjectURL(file);
            const item = {
                file,
                height: 0,
                id: createId(),
                previewUrl,
                status: 'ready',
                width: 0,
            };
            state.files.push(item);

            try {
                const dimensions = await imageDimensions(previewUrl);
                item.width = dimensions.width;
                item.height = dimensions.height;
            } catch (error) {
                item.status = 'error';
                item.errorMessage = describe(error, 'capture.decodeError');
            }
        }

        render();
    }

    function removeFile(id) {
        if (state.processing) return;

        const index = state.files.findIndex((item) => item.id === id);
        if (index < 0) return;

        URL.revokeObjectURL(state.files[index].previewUrl);
        state.files.splice(index, 1);
        render();
    }

    function clearFiles() {
        if (state.processing) return;
        state.files.forEach((item) => URL.revokeObjectURL(item.previewUrl));
        state.files = [];
        render();
    }

    function imageRow(item) {
        const row = document.createElement('article');
        row.className = `image-row ${item.status}`;
        row.innerHTML = [
            '<div class="image-preview"><img alt=""></div>',
            '<div class="image-copy">',
            '  <strong class="image-name"></strong>',
            '  <div class="image-meta"><span class="dimensions"></span><span class="size"></span></div>',
            '  <span class="image-status"></span>',
            '  <small class="image-error" hidden></small>',
            '</div>',
            '<button class="ui-button ui-icon-button remove-button" type="button"></button>',
        ].join('');

        const preview = row.querySelector('img');
        preview.src = item.previewUrl;
        bind(preview, message('capture.preview', { name: item.file.name }), 'alt');
        row.querySelector('.image-name').textContent = item.file.name;
        bind(row.querySelector('.dimensions'), item.width && item.height
            ? () => `${number(item.width)} × ${number(item.height)} px`
            : message('capture.readingSize'));
        bind(row.querySelector('.size'), () => formatBytes(item.file.size));
        setBadge(row.querySelector('.image-status'), 'image', item.status);
        const error = row.querySelector('.image-error');
        error.hidden = item.status !== 'error';
        if (!error.hidden) bind(error, item.errorMessage);

        const removeButton = row.querySelector('.remove-button');
        setAction(removeButton, 'trash-2', message('capture.remove', { name: item.file.name }), true);
        removeButton.disabled = state.processing;
        removeButton.addEventListener('click', () => removeFile(item.id));

        return row;
    }

    function renderList() {
        const fragment = document.createDocumentFragment();
        state.files.forEach((item) => fragment.appendChild(imageRow(item)));
        elements.imageList.replaceChildren(fragment);
        elements.emptyState.hidden = state.files.length > 0;
    }

    function renderSummary() {
        const count = state.files.length;
        const size = state.files.reduce((total, item) => total + item.file.size, 0);
        const hasInvalidImage = state.files.some((item) => !item.width || !item.height);

        elements.heroCount.textContent = String(count);
        bind(elements.totalSize, () => formatBytes(size));
        elements.clearButton.disabled = state.processing || count === 0;
        elements.captureButton.disabled = state.processing || count === 0 || hasInvalidImage;
        elements.singleUploadButton.disabled = state.processing || count >= MAX_FILES;
        elements.batchUploadButton.disabled = state.processing || count >= MAX_FILES;
    }

    function render() {
        renderList();
        renderSummary();
    }

    async function chooseDirectory(options = {}) {
        if (!supportsDirectoryPicker) {
            toast(message('capture.noFolderPicker'), message('capture.downloadFallback'), true);
            return null;
        }

        try {
            const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
            const permission = typeof handle.requestPermission === 'function'
                ? await handle.requestPermission({ mode: 'readwrite' })
                : 'granted';

            if (permission !== 'granted') {
                throw localError('capture.permission');
            }

            state.directoryHandle = handle;
            bind(elements.folderName, handle.name);
            bind(elements.folderHelp, message('capture.permissionGranted'));
            toast(message('capture.folderSelected'), message('capture.folderSelectedDetail', { name: handle.name }));
            return handle;
        } catch (error) {
            if (error && error.name === 'AbortError') {
                if (!options.quietCancel) toast(message('capture.noFolder'), message('capture.selectionCanceled'), true);
                return null;
            }

            toast(message('capture.folderOpenError'), describe(error, 'capture.checkPermission'), true);
            return null;
        }
    }

    function subfolderSegments() {
        const value = elements.subfolderInput.value.trim();
        if (!value) return [];

        return value
            .split(/[\\/]+/)
            .map((segment) => sanitizeName(segment, ''))
            .filter((segment) => segment && segment !== '.' && segment !== '..');
    }

    async function outputDirectory(baseHandle) {
        let currentHandle = baseHandle;

        for (const segment of subfolderSegments()) {
            currentHandle = await currentHandle.getDirectoryHandle(segment, { create: true });
        }

        return currentHandle;
    }

    async function captureBlob(item) {
        const image = new Image();
        image.decoding = 'async';
        image.src = item.previewUrl;

        if (typeof image.decode === 'function') {
            await image.decode();
        } else {
            await new Promise((resolve, reject) => {
                image.onload = resolve;
                image.onerror = () => reject(localError('capture.decodeError'));
            });
        }

        const width = image.naturalWidth;
        const height = image.naturalHeight;
        if (!width || !height) throw localError('capture.invalidDimensions');

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;

        const context = canvas.getContext('2d', { alpha: item.file.type !== 'image/jpeg' });
        if (!context) throw localError('capture.noCanvas');

        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, width, height);

        const blob = await new Promise((resolve, reject) => {
            canvas.toBlob(
                (result) => result ? resolve(result) : reject(localError('capture.encodeError')),
                item.file.type,
                1,
            );
        });

        return { blob, height, width };
    }

    async function writeFile(directory, name, blob) {
        const fileHandle = await directory.getFileHandle(name, { create: true });
        const writable = await fileHandle.createWritable();

        try {
            await writable.write(blob);
            await writable.close();
        } catch (error) {
            if (typeof writable.abort === 'function') await writable.abort().catch(() => {});
            throw error;
        }
    }

    function downloadFile(name, blob) {
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = name;
        anchor.hidden = true;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 2000);
    }

    function setProgress(current, total, name) {
        const percentage = total ? Math.round((current / total) * 100) : 0;
        bind(elements.progressText, name ? message('capture.progress', { name }) : message('capture.preparing'));
        elements.progressPercent.textContent = `${percentage}%`;
        elements.progressBar.style.width = `${percentage}%`;
    }

    async function captureAll() {
        if (state.processing || !state.files.length) return;

        let baseDirectory = state.directoryHandle;
        if (supportsDirectoryPicker && !baseDirectory) {
            baseDirectory = await chooseDirectory({ quietCancel: true });
            if (!baseDirectory) return;
        }

        let destination = null;
        if (baseDirectory) {
            try {
                destination = await outputDirectory(baseDirectory);
            } catch (error) {
                toast(message('capture.createFolderError'), describe(error, 'capture.renameFolder'), true);
                return;
            }
        }

        state.processing = true;
        state.files.forEach((item) => {
            item.status = 'ready';
        });
        elements.progress.hidden = false;
        setProgress(0, state.files.length, '');
        render();

        const batchTimestamp = timestamp();
        let success = 0;
        let failed = 0;

        for (let index = 0; index < state.files.length; index += 1) {
            const item = state.files[index];
            const name = outputName(item, index, batchTimestamp);
            item.status = 'processing';
            setProgress(index, state.files.length, item.file.name);
            renderList();

            try {
                const result = await captureBlob(item);
                if (result.width !== item.width || result.height !== item.height) {
                    throw localError('capture.dimensionMismatch');
                }

                if (destination) {
                    await writeFile(destination, name, result.blob);
                } else {
                    downloadFile(name, result.blob);
                }

                item.status = 'done';
                success += 1;
            } catch (error) {
                item.status = 'error';
                item.errorMessage = describe(error, 'capture.failed');
                failed += 1;
            }

            setProgress(index + 1, state.files.length, item.file.name);
            renderList();
        }

        state.processing = false;
        renderSummary();

        if (failed) {
            toast(message('capture.batchDone'), message('capture.batchPartial', { success: () => number(success), failed: () => number(failed) }), true);
        } else {
            toast(message('capture.exportDone'), message(destination ? 'capture.exportSelected' : 'capture.exportDownloads', {
                count: () => number(success),
            }));
        }
    }

    function initializeDirectorySupport() {
        if (!supportsDirectoryPicker) {
            bind(elements.folderName, message('capture.useDownloads'));
            bind(elements.folderHelp, message('capture.noFolderPicker'));
            bind(elements.browserHelp, message('capture.downloadBrowser'));
        }
    }

    elements.singleUploadButton.addEventListener('click', (event) => {
        event.stopPropagation();
        openFilePicker('single');
    });

    elements.batchUploadButton.addEventListener('click', (event) => {
        event.stopPropagation();
        openFilePicker('batch');
    });

    elements.fileInput.addEventListener('change', (event) => addFiles(event.target.files, state.inputMode));
    elements.dropZone.addEventListener('click', (event) => {
        if (!event.target.closest('button, input')) openFilePicker('batch');
    });

    ['dragenter', 'dragover'].forEach((eventName) => {
        elements.dropZone.addEventListener(eventName, (event) => {
            event.preventDefault();
            event.stopPropagation();
            elements.dropZone.classList.add('dragging');
        });
    });

    ['dragleave', 'drop'].forEach((eventName) => {
        elements.dropZone.addEventListener(eventName, (event) => {
            event.preventDefault();
            event.stopPropagation();
            elements.dropZone.classList.remove('dragging');
        });
    });

    elements.dropZone.addEventListener('drop', (event) => addFiles(event.dataTransfer.files, 'batch'));
    window.addEventListener('dragover', (event) => event.preventDefault());
    window.addEventListener('drop', (event) => event.preventDefault());

    elements.clearButton.addEventListener('click', clearFiles);
    elements.folderPicker.addEventListener('click', () => chooseDirectory());
    elements.captureButton.addEventListener('click', captureAll);
    window.addEventListener('beforeunload', () => state.files.forEach((item) => URL.revokeObjectURL(item.previewUrl)));

    initializeDirectorySupport();
    render();
}());
