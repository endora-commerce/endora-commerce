---
"@endora-commerce/mod-inventory": patch
---

The stock list and the stock figures of a product show, per warehouse, the reserved pieces not sent yet, the reserved pieces of orders already sent or completed, and what can still be ordered. The figures count the orders of every organization, and a reservation made before 0.118.0, which records no stock row, on its line's own row. The sent pieces are read in two statements, however many reservations a warehouse holds. When the orders cannot be read, `GET /api/v1/admin/inventory/levels` and `…/variant-levels` answer `503`. The guide explains that a sent order keeps its reservation until a stock synchronisation with a source system releases it, and what to type after counting the shelf (#3841).
