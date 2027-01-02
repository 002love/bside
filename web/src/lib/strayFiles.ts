/** Keeps a file that misses every place for files from opening in the window instead of bside. */
export function ignoreStrayFiles(): void {
  const keepPage = (event: DragEvent) => {
    if (event.dataTransfer?.types.includes('Files')) event.preventDefault();
  };
  window.addEventListener('dragover', keepPage);
  window.addEventListener('drop', keepPage);
}
