```mermaid
flowchart TD
    Start["Start controle_metier attempt"] --> Init{"Set dépôt to CONTROLE_IN_PROGRESS"}
    Init -->|Write failed| Retry{"pg-boss: retries left?"}
    Init -->|Write succeeded| Controls["Run V1/V2 controls and save the outcome"]
    Controls -->|Controls passed| Sandre["Enqueue controle_sandre_upload"]
    Controls -->|Business rejection saved| Report["Enqueue diffusion_rapport"]
    Controls -->|Exception caught| Technical["Try to save E2_999, then reject the dépôt<br/>with CONTROLE_METIER_TECHNICAL_FAILURE"]
    Technical -->|Dépôt rejection saved| Done["Queue job completed"]
    Technical -->|Dépôt write failed| Retry
    Sandre -->|Enqueue returned| Done
    Report -->|Enqueue returned| Done
    Sandre -->|Enqueue threw| Retry
    Report -->|Enqueue threw| Retry
    Retry -->|Yes| Start
    Retry -->|No| Failed["Queue job failed — no dead-letter handler"]
```