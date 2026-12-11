```mermaid
flowchart TD
    subgraph Scan["antivirus_scan — initial attempt plus up to 3 retries"]
        Start["Load the dépôt"] --> Eligible{"Still awaiting antivirus for this file,<br/>with no accepted verdict for it?"}
        Eligible -->|No| Done["Scan job completed"]
        Eligible -->|Yes| Prepare["Stream the file to the scanner, use the configured bypass,<br/>or reconcile existing evidence"]
        Prepare --> Finish{"finishScan: recheck the dépôt<br/>and evidence under the row lock"}

        Finish -->|No change needed| Done
        Finish -->|New clean or ignored verdict| Accepted["Repository saves the verdict;<br/>AntivirusProcessorService enqueues process_file<br/>in the same transaction"]
        Finish -->|Rejected or non-retryable error| Rejected["Persist the outcome and reject the dépôt"]
        Finish -->|Retryable scan error| Last{"Is this the last attempt?"}
        Last -->|No| Raise["Commit the error evidence, then throw ANTIVIRUS_RETRY"]
        Last -->|Yes| Exhausted["Commit the error evidence and reject the dépôt with<br/>ANTIVIRUS_RETRY_EXHAUSTED"]
        Accepted --> Done
        Rejected --> Done
        Exhausted --> Done

        Start -.->|Lookup fails| FinalFailure{"Final attempt?"}
        Prepare -.->|Unexpected exception| FinalFailure
        Finish -.->|Validation, write, or enqueue fails| FinalFailure
        FinalFailure -->|No| Fail["Throw ANTIVIRUS_RETRY"]
        FinalFailure -->|Yes| Reject["In a new transaction, recheck eligibility and evidence;<br/>reject with ANTIVIRUS_RETRY_EXHAUSTED if still pending"]
        Reject -->|Even if persistence fails| Fail
    end

    Raise --> Retry{"pg-boss: retries left?"}
    Fail --> Retry
    Scan -.->|Attempt expires| Retry
    Retry -->|Yes| Start
    Retry -->|No| Failed["Scan job failed; no dead-letter job is enqueued.<br/>The dépôt may still be awaiting antivirus."]
```
