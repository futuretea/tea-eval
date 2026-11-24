from dataclasses import dataclass
from datetime import date


@dataclass
class Invoice:
    id: int
    customer_id: int
    issued_at: date
    pdf_path: str
