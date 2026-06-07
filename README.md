# 🚀 Autonomous Cold-Outreach Pipeline

An automated, resilient command-line program in Node.js that executes a 4-stage cold-outreach pipeline starting from a single seed company domain. 

The pipeline uses **Apollo.io** for firmographic lookalike discovery, **Prospeo** for executive contact enrichment and email verification, and **Brevo** for personalized transactional outreach, complete with safety checkpoints, rate limiting, and database checkpoints.

---

## 📊 Workflow & Data Flow Diagram

```mermaid
graph TD
    %% Styling
    classDef stageStyle fill:#1e1e2f,stroke:#6c5ce7,stroke-width:2px,color:#fff;
    classDef fileStyle fill:#2d3436,stroke:#dfe6e9,stroke-width:1px,color:#dfe6e9,stroke-dasharray: 5 5;
    classDef checkStyle fill:#e67e22,stroke:#d35400,stroke-width:2px,color:#fff;

    %% Elements
    Seed([Seed Domain: stripe.com or zomato.com]) --> S1[Stage 1: Discovery <br/> Apollo.io API]
    S1 --> S1_Out[data/companies.json]:::fileStyle
    
    S1_Out --> S2[Stage 2: Enrichment <br/> Prospeo Search API]
    S2 --> S2_Out[data/contacts.json]:::fileStyle
    
    S2_Out --> S3[Stage 3: Verification <br/> Prospeo Enrich API]
    S3 --> S3_Out[data/verified.json]:::fileStyle
    
    S3_Out --> SC{Safety Checkpoint <br/> utils/prompt.js}:::checkStyle
    
    SC -- "User Aborts (n)" --> Stop([Exit Pipeline Safely])
    SC -- "User Approves (y)" --> S4[Stage 4: Outreach <br/> Brevo SDK]
    
    S4 --> S4_Out[data/sent.json]:::fileStyle
    S4_Out --> End([Pipeline Complete])

    %% Class assignment
    class S1,S2,S3,S4 stageStyle;
```

---

## 🔍 Detailed Data Matching Strategy & Architecture

Here is the exact technical detail of how each stage processes and maps data to move from a generic domain to a highly personalized email.

### 🏢 Stage 1: Discovery (Apollo.io)
This stage is responsible for identifying the "profile" of your seed domain and querying the Apollo database for lookalike entities.

```mermaid
sequenceDiagram
    participant CLI as CLI Input
    participant AE as Apollo /enrich
    participant AS as Apollo /search
    participant CP as data/companies.json

    CLI->>AE: GET ?domain=zomato.com
    Note over AE: Retrieves: <br/> • estimated_num_employees (e.g. 4000)<br/> • country (e.g. India)<br/> • industries (e.g. Food & Beverages)
    AE-->>CLI: Return organization profile

    Note over CLI: Derived Parameters:<br/> • Range: 2001-5000, 5001-10000<br/> • Location: India<br/> • Tags: ['food & beverages', 'technology']

    CLI->>AS: POST /organizations/search (payload with derived filters)
    AS-->>CLI: Return list of lookalike organizations
    CLI->>CP: Save filtered list (TCS, Britannia, etc.)
```

#### Headcount Dynamic Mapping Rules
To keep lookalikes relevant, the pipeline maps the seed headcount to adjacent headcount categories:
* **Seed <= 10:** `['1,10', '11,20']`
* **Seed 11-50:** `['11,20', '21,50', '51,200']`
* **Seed 51-200:** `['21,50', '51,200', '201,500']`
* **Seed 201-1,000:** `['201,500', '501,1000', '1001,2000']`
* **Seed 1,001-5,000:** `['1001,2000', '2001,5000', '5001,10000']`
* **Seed > 5,000:** `['5001,10000', '10001']`

---

### 👤 Stage 2: Enrichment (Prospeo /search-person)
Takes the lookalike company domains list (`data/companies.json`) and queries Prospeo to identify C-suite or VP decision-makers.

1. **Subdomain Prevention (Critical Fix)**: 
   Prospeo does not support subdomains (e.g., `jaipur.manipal.edu`). The pipeline runs domains through a custom extractor to strip them back to their root domain (e.g., `manipal.edu`) before sending them.
2. **Seniority Filters**:
   Filters candidates strictly targeting: `Founder/Owner`, `C-Suite`, `Partner`, `Vice President`, and `Head`.
3. **Response Parsing**:
   Prospeo lists results at the root of the array. The parser maps the fields safely:
   ```javascript
   personId:      item.person_id     || item.id,
   firstName:     item.first_name    || '',
   lastName:      item.last_name     || '',
   title:         item.current_job_title || item.job_title,
   linkedinUrl:   item.linkedin_url  || '',
   ```

---

### 🛡️ Stage 3: Verification (Prospeo /enrich-person)
Takes the leads from Stage 2 and resolves their email addresses using a unified, SMTP-verified enrichment process.

* **Unified Parameter Matching**: Passes both `person_id` and `linkedin_url` (derived from Stage 2) inside the nested `data` object to ensure maximum resolution precision.
* **Credit Saver**: Uses `only_verified_email: true` to prevent Prospeo from returning unverified or catch-all addresses.
* **Response Handling**: Extracts emails from the nested object structure:
  ```json
  "email": {
    "status": "VERIFIED",
    "email": "rahulmahajan@britindia.com"
  }
  ```
  Only contacts returning status `VERIFIED` (case-insensitive) are allowed into `data/verified.json`, protecting your cold outreach domain from bounces.

---

### ✉️ Stage 4: Outreach (Brevo SDK)
Sends the actual cold outreach emails only after the manual prompt verification.

* **SDK Integration**: Utilizes `@getbrevo/brevo` version `2.2.0`. Initializes securely using the official `.setApiKey()` constructor:
  ```javascript
  const apiInstance = new brevo.TransactionalEmailsApi();
  apiInstance.setApiKey(brevo.TransactionalEmailsApiApiKeys.apiKey, config.brevo.apiKey);
  ```
* **Personalized HTML Templates**: Compiles variables (`{{firstName}}` and `{{companyName}}`) dynamically into a fully responsive HTML outreach email structure.
* **Safety Net**: Writes send receipts (status, timestamps, message IDs) to `data/sent.json` to create a clear audit trail.

---

## ⚙️ Project Configuration & Setup

### 1. Requirements
* Node.js v18.0.0 or higher.
* Apollo.io Developer Account (API Key).
* Prospeo Account (API Key).
* Brevo Account (API Key + verified Sender email).

### 2. Environment Variables (`.env`)
Create a `.env` file in the root of the project:
```ini
APOLLO_API_KEY=your_apollo_api_key_here
PROSPEO_API_KEY=your_prospeo_api_key_here
BREVO_API_KEY=your_brevo_api_key_here

# Sender Details (Must be verified in your Brevo account)
BREVO_FROM_EMAIL=animesh@subspace-project.me
BREVO_FROM_NAME=Animesh Tripathi

# Pipeline Caps
MAX_COMPANIES=3
MAX_CONTACTS_PER_COMPANY=2
```

### 3. Setup Commands
Install the dependencies and run the program:
```bash
# Install packages
npm install

# Run the pipeline for a seed domain
node index.js stripe.com
```

---

## 🛡️ Resilience & Rate Limiting Features

* **Exponential Backoff**: Configured under `utils/rateLimiter.js` to intercept HTTP `429` (rate limits) and `5xx` (server issues) to retry requests automatically.
* **Delay Intervals**: Respects Prospeo's limits by applying a **3.2-second sleep** between queries.
* **Audit Checkpointing**: Intermediate state files are saved to `data/` at the end of each stage. If you abort the pipeline, you can run Stage 4 immediately using the already saved `data/verified.json` without wasting API credits.

<!-- Last update commit -->
