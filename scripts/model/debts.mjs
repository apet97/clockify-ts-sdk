const identifiers=(prefix,names)=>Object.freeze(names.trim().split(/\s+/).map(x=>prefix+"."+x));

export const debts=identifiers("debt",`
    webhook-status evidence-currency approval-withdraw approval-resubmit approval-authorization approval-changes
    description-on-read missing-task receipt-404 profile-404 timeoff-policy-404 amounts empty-cost empty-profit
    tied-names running-other-role deleted-entries non-project-rates entry-webhook page-size plan-context start-optionality
`);
export const dataQuestions=identifiers("data",`
    amount-units entry-rate-null report-shapes currency-scalar earned-time range-bounds entry-rounding currency-count
    range-crossing multi-tag rounding-ties running-report currency-format mixed-rates zero-rate feature-off
    historical-client rounding-modes lag entry-flags feed-consumption
`);

export function checkDebts(index) {
    for(const id of [...debts,...dataQuestions]) {
        const c=index.get(id)?.claim;
        if(!c || c.label==="unknown" && !c.wanted?.trim())throw new Error("Missing open question or probe "+id);
    }
}
