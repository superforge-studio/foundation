// US dollars, in words a person reads

const WHOLE = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0
})

const WITH_CENTS = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD"
})

/**
 * An amount of US dollars: "$5", "$12.40", "$1,200". One under a cent is
 * "less than $0.01", since it isn't nothing.
 */
export function dollars(amount: number) {
    if (amount > 0 && amount < 0.01) {
        return "less than $0.01"
    } else {
        return (Number.isInteger(amount) ? WHOLE : WITH_CENTS).format(amount)
    }
}
