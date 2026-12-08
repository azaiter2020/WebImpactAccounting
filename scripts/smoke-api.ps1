param(
  [Parameter(Mandatory = $true)]
  [string] $Token
)

$ErrorActionPreference = 'Stop'
$baseUrl = 'http://127.0.0.1:3001'
$entityId = '22222222-2222-4222-a222-222222222222'
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddHHmmss')
$headers = @{
  Authorization = "Bearer $Token"
  Accept = 'application/json'
}

function Invoke-SmokePost {
  param(
    [string] $Name,
    [string] $Path,
    [hashtable] $Body
  )

  try {
    $response = Invoke-RestMethod `
      -Method Post `
      -Uri "$baseUrl$Path" `
      -Headers $headers `
      -ContentType 'application/json' `
      -Body ($Body | ConvertTo-Json -Depth 8)
    Write-Host "PASS $Name"
    return $response
  } catch {
    $status = $_.Exception.Response.StatusCode.value__
    Write-Host "FAIL $Name HTTP $status"
    Write-Host $_.ErrorDetails.Message
    return $null
  }
}

$customer = Invoke-SmokePost -Name 'Create customer' `
  -Path "/api/v1/entities/$entityId/customers" `
  -Body @{
    code = "CUST-$stamp"
    name = "Smoke Customer $stamp"
    email = "customer-$stamp@smoke.local"
    currency = 'LBP'
    paymentTermDays = 30
    creditLimit = 100000
  }

$supplier = Invoke-SmokePost -Name 'Create supplier' `
  -Path "/api/v1/entities/$entityId/suppliers" `
  -Body @{
    code = "SUP-$stamp"
    name = "Smoke Supplier $stamp"
    email = "supplier-$stamp@smoke.local"
    currency = 'LBP'
    paymentTermDays = 30
    withholdingTaxRate = 0
  }

$item = Invoke-SmokePost -Name 'Create inventory item' `
  -Path "/api/v1/entities/$entityId/items" `
  -Body @{
    code = "ITEM-$stamp"
    name = "Smoke Item $stamp"
    barcode = "BAR-$stamp"
    itemType = 'STOCK'
    valuationMethod = 'WEIGHTED_AVERAGE'
    baseUomCode = 'EA'
    standardCost = 100
  }

$warehouse = Invoke-SmokePost -Name 'Create warehouse' `
  -Path "/api/v1/entities/$entityId/warehouses" `
  -Body @{
    code = "WH-$stamp"
    name = "Smoke Warehouse $stamp"
    allowNegativeStock = $false
  }

$project = Invoke-SmokePost -Name 'Create project' `
  -Path "/api/v1/entities/$entityId/projects" `
  -Body @{
    code = "PRJ-$stamp"
    name = "Smoke Project $stamp"
    startDate = '2026-12-01'
    endDate = '2026-12-31'
    budgetAmount = 500000
  }

$group = Invoke-SmokePost -Name 'Create consolidation group' `
  -Path '/api/v1/consolidation/groups' `
  -Body @{
    parentEntityId = $entityId
    name = "Smoke Group $stamp"
    functionalCurrency = 'LBP'
    consolidationMethod = 'FULL'
  }

$report = Invoke-SmokePost -Name 'Create report definition' `
  -Path '/api/v1/reports/definitions' `
  -Body @{
    code = "RPT-$stamp"
    name = "Smoke Report $stamp"
    reportType = 'DASHBOARD'
    legalEntityId = $entityId
  }

$exportJob = Invoke-SmokePost -Name 'Queue export job' `
  -Path '/api/v1/integrations/exports' `
  -Body @{
    type = 'TRIAL_BALANCE'
    format = 'CSV'
    legalEntityId = $entityId
    idempotencyKey = "export-$stamp"
  }

try {
  $customers = Invoke-RestMethod -Method Get `
    -Uri "$baseUrl/api/v1/entities/$entityId/customers" `
    -Headers $headers
  Write-Host "PASS List customers ($($customers.customers.Count))"
} catch {
  Write-Host "FAIL List customers HTTP $($_.Exception.Response.StatusCode.value__)"
}

try {
  $items = Invoke-RestMethod -Method Get `
    -Uri "$baseUrl/api/v1/entities/$entityId/items" `
    -Headers $headers
  Write-Host "PASS List inventory items ($($items.items.Count))"
} catch {
  Write-Host "FAIL List inventory items HTTP $($_.Exception.Response.StatusCode.value__)"
}

Write-Host "Customer ID: $($customer.id)"
Write-Host "Supplier ID: $($supplier.id)"
Write-Host "Item ID: $($item.id)"
Write-Host "Warehouse ID: $($warehouse.id)"
Write-Host "Project ID: $($project.id)"
Write-Host "Consolidation group ID: $($group.id)"
Write-Host "Report definition ID: $($report.id)"
Write-Host "Export job ID: $($exportJob.id)"
