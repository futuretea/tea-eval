# billing-portal

Customer self-service portal on the public internet (~2k business customers). Single Flask instance.

- Login already exists; every authenticated request has `current_user.customer_id`.
- `src/models.py` — `Invoice(id, customer_id, issued_at, pdf_path)`; ids are sequential integers.
- Invoice PDFs are written to local disk under `invoices/` by the monthly billing job.
