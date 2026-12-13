# Deployed workload browser checks

## WORKLOAD-E2E-001

The Ostya foundation workflow runs this `@e2e` `@workloads` check against the synthetic AWS scan with an administrator account.

1. Open the suggested **main** workload. Verify the AWS diagram renders in the ELK canvas and press Enter on the main queue.
2. Switch to Data. Verify the queue reports unsupported coverage.
3. Open Manage and choose Dismiss suggestions. Check that Apply change stays disabled until a resource is selected. Close without saving.
4. At mobile width, open a retained revision and verify the selected queue stays highlighted. Check that management controls are absent and return to the latest results.
