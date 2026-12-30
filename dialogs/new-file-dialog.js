(function () {
  const params = new URLSearchParams(location.search);
  const defaultName = params.get('default') || 'Untitled';
  const form = document.getElementById('new-file-form');
  const input = document.getElementById('name-input');
  const extension = document.getElementById('file-extension');
  const feedback = document.getElementById('feedback');
  const cancelBtn = document.getElementById('cancel-btn');
  let selectedExtension = params.get('extension') || '.excalidraw';
  let existingNames = new Set();

  input.placeholder = defaultName;

  function updateFeedback() {
    extension.value = drawingExtension(cleanFileName(input.value)) || selectedExtension;
    const base = sanitizeBaseName(input.value) || defaultName;
    const available = availableFileName(base, extension.value, existingNames);
    const collision = available !== base + extension.value;
    feedback.textContent = collision ? `Name already exists. Will save as: ${available}` : `Will save as: ${available}`;
    feedback.classList.toggle('danger', collision);
  }

  extension.addEventListener('change', () => {
    selectedExtension = extension.value;
    if (drawingExtension(cleanFileName(input.value))) input.value = sanitizeBaseName(input.value);
    updateFeedback();
  });
  input.addEventListener('input', updateFeedback);
  updateFeedback();
  input.focus();

  window.newFileDialogAPI.getExistingNames().then((names) => {
    existingNames = new Set(names);
    updateFeedback();
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const base = sanitizeBaseName(input.value) || defaultName;
    window.newFileDialogAPI.submit(base + extension.value);
  });

  cancelBtn.addEventListener('click', () => {
    window.newFileDialogAPI.cancel();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      window.newFileDialogAPI.cancel();
    }
  });
})();
