# Expense rows on one date, and the expense report

Staff record a whole day's expenses on one screen. The date is chosen once. Each block is one paid-from account and one subcategory, then amount and note on the same row, like an order line. Reports, then Ledger, then Expenses lists one row per expense, with the same date buttons as Confirmed orders.

Add expense, the one-expense box, stays as it is. Vendor payments, account balances, the analytics reports, and the customer passbook stay as they are.

## Multiple expenses

Staff who can already record an expense use this.

The date sits once at the top. It starts as today in India. Every block uses that date. Changing it changes the date for all of them.

A block has Paid from, then Subcategory. Under Paid from, red text shows that account's saved balance. Under Subcategory, red text shows that subcategory's saved expense total. The amount being typed is not included. If a balance cannot be loaded, the line says so and does not show ₹0. Under the chosen subcategory, the main category is shown, for example Activa refill with Fuel under it.

There is no name field. The first amount row appears when a subcategory is selected. A row is one line with two columns: Amount and Note. Note is optional. Enter in Amount or Note adds the next row and places the cursor in its amount. A row can be removed.

Under the rows of a block is that block's total. Add another expense sits under the last block and moves down as rows are added. It starts a new block with its own Paid from and Subcategory. The date stays. A block other than the only one can be removed.

Under all of the blocks is the grand total. Save and proceed opens the check. It does not save.

The check shows the date, each paid-from account, each subcategory with its main category, each amount and note, each block total, the grand total, and the same red balances. Back returns the same blocks. Confirm writes every kept row once, all on the page date.

A row with no amount is left out. A block with no paid-from account, no subcategory, and no amount is left out, even if a note was typed. If nothing remains, the screen says "Add at least one expense" and writes nothing. A block with an amount but no subcategory is not saved. The check stays open and says which block is missing the subcategory. If one row is rejected, nothing is written and the check stays open with the reason. An amount larger than the account balance still saves.

What is stored on each row: the page date, the paid-from account, the subcategory, the subcategory name as the expense description, and the note as the reference. A note longer than 255 characters is refused. The next time the form opens, the new expenses are included. The day book and the expense list show each row on that date.

## Add a category from the form

Next to the subcategory list is Add subcategory. The expense form stays open behind it, and amounts already typed stay.

The window asks for a main category. Beside that list is Create main category. That opens a second window on top. As the name is typed, main categories already on file whose names contain those letters, ignoring capitals, are listed. Picking one uses it and does not create another. A name that matches an existing main category, ignoring capitals, is not created again. A blank name is not saved. The window stays open and says the name is missing. Saving a new name closes only the top window. The subcategory window stays open, and the new main category is selected.

The subcategory name works the same way, against the subcategories of the selected main category. Names that contain the typed letters, ignoring capitals, are listed. A subcategory name that matches one already under that main category, ignoring capitals, is not created again. Saving closes the window. The expense form has that subcategory selected, and its main category is shown underneath.

Creating uses the heads already on file. A new main category is a new head. A new subcategory is a new sub-head under the selected head.

## Expense report

Reports, then Ledger, then Expenses is a list of expenses. The head, sub-head, count, and total table is no longer this screen. New head, Sub-head, and Edit are not on this report. A new category is created from Multiple expenses. Renaming an existing category is not part of this change.

Each row is one expense: date, main category, subcategory, paid from, note, and amount. An empty note is a dash. The older description is not a column. Rows are oldest first. The total of the rows on screen is at the bottom.

Above the list are Today, 7 days, This month, All, and Custom, with From and To, the same controls as Confirmed orders. The report opens on All. Today is the India calendar day. 7 days is that day and the six days before it. This month is the first day of the India month through today. All has no date limit. Custom uses From and To. The dates are India calendar days.

Under the dates are main category, subcategory, and paid from. Each starts as All. The filters combine. A subcategory shows only that subcategory. A main category shows every subcategory under it. A paid-from choice shows only that account. A subcategory that is not under the chosen main category shows no rows.

PDF, Print, and Excel use the same rows, the same filters, and the same total. If the report cannot be loaded, it says so and does not show a total of ₹0. If nothing matches, it says there are no expenses. An expense that is no longer on file is not listed.

The Expense by category tile opens this same list.

## Back

Back on this report, on a customer report, and on any other report opened from Reports, returns to the reports list for the group that was open. It does not open Money.

## How we know it worked

Two blocks on one date, from two accounts and two subcategories, save as two rows on that date. The report shows both, with the grand total. Filtering by one subcategory, one main category, one account, and one day each hides the other row. A main category name that already exists is not created twice. A subcategory name that already exists under that main category is not created twice. Back from the expense report and from a customer report returns to Reports.
