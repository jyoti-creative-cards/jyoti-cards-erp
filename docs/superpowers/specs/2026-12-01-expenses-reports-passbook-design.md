# Expenses, vendor date, reports, and the customer passbook

Staff record many expenses in sets, date a vendor payment, and see one balance per payment account. Admin gets four date-range reports on Analytics. A signed-in customer sees what they owe, their last payment, and a passbook.

The duplicate ₹4700 receipt for MOHM BHAI DEWAS is already removed. Receipt 206 remains: ₹4700 on 13 Nov 2026, received into NC. This spec does not touch that row again.

## Multiple expenses

Staff who can already record an expense use this. Add expense, the one-expense box, stays as it is.

Multiple expenses is one page of sets. A set has one date, one paid-from account, and one subcategory. Under those, the red text shows that account’s balance and that subcategory’s expense total, in brackets. The balances are the figures already saved. The amount being typed is not included. If a balance cannot be loaded, the line says so and does not show ₹0.

The rows under a set are name, amount, and an optional note. Name is required and is stored as the expense description. Amount is required and must be above zero. The note is optional, stored as the reference, and refused when it is longer than 255 characters. Enter on a row adds the next row. A row with no name and no amount is left out. A row that is only partly filled stays on the page. The message names that set by its date and subcategory, and says whether the name or the amount is missing.

Add another expense starts a new set under the previous one, with its own date, account, subcategory, red balances, rows, and total. Each set shows its own total under its rows.

Save and proceed opens the check. The check lists every set, its rows, its total, and the same red balances. It does not save. Back returns the same sets. Submit writes every set once. Each set keeps the date that was picked. If one row is rejected, none of them are written, and the check stays on screen with the reason. An amount larger than the account balance still saves. The next time the form opens, the new expenses are included.

The day book and the expense list show each row on the date of its set.

## Vendor payment date

The quick vendor payment, Record vendor payment, gets a date. It starts as today in India. The person can change it before Review. The check shows that date. Back keeps it. Submit stores it as the payment date. The vendor ledger shows the payment on that date. The account it was paid from goes down by the amount.

The Pay screen opened from a vendor already has a date. That screen stays as it is.

## Account balances

Paid from, a customer payment, a vendor payment, and an agent receipt use the payment accounts. Each account stands alone.

The balance adds customer payments received into that account and agent receipts received into that account. It subtracts vendor payments paid from that account and cash expenses paid from that account. A sample expense does not change it. A reversed customer payment is left out. A deleted customer payment is left out. Freight is left out. There is no opening figure from Tally.

Mohammad’s remaining ₹4700 into NC counts once, on NC.

## Analytics reports

Analytics stays admin-only. Staff do not see the tiles and get no data from these routes. Each report asks for a start date and an end date, using India calendar days. PDF, Excel, and print use the same rows as the screen.

Receipts. Every customer payment in those dates. A reversed or deleted payment is left out. An agent receipt is not in this list. Each row shows the customer, the city, the date, and the amount. The grand total is at the bottom.

Sales. Every bill whose bill date is in those dates. A cancelled or deleted bill is left out. Each row shows the customer, the city, the bill number, the items, the bill amount, and the bill date. The grand total is at the bottom.

One party. The person types a party name and the dates. If several parties match, they pick one. If none match, the screen says so and shows no figures. The sheet shows the number of bills in the range and the number of receipts in the range. The opening balance is what they owed at the start of the range. The closing balance without the opening is the bills in the range, minus the credit notes in the range, minus the receipts in the range. The closing balance with the opening is the opening plus that figure. The sheet also shows the date of the last payment on or before the end date. The ratio is the sales in the range divided by the closing balance with the opening. When that closing balance is zero, the ratio is a dash. When it is negative, the ratio is still shown.

Purchases. Goods received in those dates. A deleted receipt is left out. An order that has not been received is left out. The date is the day the goods were received in India. One block per vendor: the vendor name, then each item, the quantity received, and the amount. The amount is the billed amount on the line. When that billed amount is zero, the amount is the quantity received times the buying price on the line. Each vendor has a total. The grand total is at the bottom.

## Customer passbook

On https://jyoticards.vercel.app, after the customer signs in, the pending amount sits under their name. Next to it is the last payment and its date. If they have never paid, that line is absent.

They tap the pending amount. A statement opens, oldest line first. Each line shows the date, what it was, the bill number or the receipt number, the amount, and the balance after that line. A bill increases what they owe. A payment decreases it. An order that is not billed yet stays under Your orders.

## Tests

- Two sets with different dates, accounts, and subcategories save together, and one bad row saves nothing.
- Enter adds a row. An empty row is left out. A half-filled row is named and not saved.
- The check shows the book balances and does not save. Back restores the sets. An amount larger than the balance still saves.
- A quick vendor payment stores the chosen date, and the vendor ledger shows that date.
- A customer payment and an agent receipt increase only the account they were received in. An expense and a vendor payment decrease only the account they were paid from. A sample does not change the account. Another account does not change.
- Each analytics report returns the rows described above for a date range, refuses a staff caller, and the PDF contains those same rows.
- The customer account shows the pending amount and the last payment. The statement is oldest first and includes a bill and a payment with the balance after each line.
