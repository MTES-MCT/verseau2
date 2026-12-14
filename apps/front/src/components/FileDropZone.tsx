import { useState } from 'react';
import { Alert } from '@codegouvfr/react-dsfr/Alert';
import './FileDropZone.css';

interface FileDropZoneProps {
  file: File | null;
  disabled: boolean;
  onSelect: (file: File) => void;
}

function formatFileSize(bytes: number) {
  if (bytes < 1024) {
    return `${bytes} o`;
  }
  const inMegabytes = bytes >= 1024 ** 2;
  const size = bytes / (inMegabytes ? 1024 ** 2 : 1024);
  return `${size.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} ${inMegabytes ? 'Mo' : 'Ko'}`;
}

export function FileDropZone({ file, disabled, onSelect }: FileDropZoneProps) {
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState(false);

  function select(files: FileList | null) {
    if (disabled || !files?.length) {
      return;
    }
    if (files.length !== 1) {
      setError(true);
      return;
    }
    setError(false);
    onSelect(files[0]);
  }

  return (
    <>
      <label
        className={`drop-zone fr-p-3w ${dragging ? 'is-dragged-over' : ''}`}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(!disabled);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          select(event.dataTransfer.files);
        }}
      >
        <span className="fr-icon-upload-line fr-icon--lg" aria-hidden="true" />
        <span className="drop-zone-description" aria-live="polite">
          {file ? (
            <>
              <strong>{file.name}</strong>
              <span className="drop-zone-size fr-ml-1w">{formatFileSize(file.size)}</span>
            </>
          ) : (
            <strong>Glissez-déposez votre fichier XML ici ou</strong>
          )}
        </span>
        <span className="fr-btn" aria-disabled={disabled}>
          {file ? 'Remplacer le fichier' : 'Sélectionner un fichier'}
        </span>
        <input
          type="file"
          accept=".xml"
          disabled={disabled}
          aria-label={file ? 'Remplacer le fichier' : 'Sélectionner un fichier'}
          onChange={(event) => {
            select(event.target.files);
            event.target.value = '';
          }}
        />
      </label>
      {error && (
        <Alert
          className="fr-mt-2w"
          severity="error"
          small
          description={`Sélectionnez un seul fichier à la fois.${file ? ' Le fichier précédent reste sélectionné.' : ''}`}
        />
      )}
    </>
  );
}
