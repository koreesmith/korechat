package ldapauth

import (
	"crypto/x509"
	"errors"
	"fmt"
	"strings"
	"time"
)

// explainTLS turns the certificate failures people actually meet into what to
// do about them. Anything else is returned as the library said it, and the
// original text is kept after the explanation so nothing is hidden.
func explainTLS(err error) string {
	raw := err.Error()
	var host x509.HostnameError
	var unknown x509.UnknownAuthorityError
	var invalid x509.CertificateInvalidError
	switch {
	case errors.As(err, &host):
		c := host.Certificate
		if len(c.DNSNames) == 0 && len(c.IPAddresses) == 0 {
			return "the directory's certificate names its host only in the old Common Name field, which is no longer accepted. " +
				"Ask for a new certificate that lists the host name as a subjectAltName (a certificate from Let's Encrypt already does). (" + raw + ")"
		}
		var names []string
		names = append(names, c.DNSNames...)
		for _, ip := range c.IPAddresses {
			names = append(names, ip.String())
		}
		return fmt.Sprintf("the directory's certificate is valid for %s, not for %q. Use one of those names in the server address. (%s)",
			strings.Join(names, ", "), host.Host, raw)
	case errors.As(err, &unknown):
		return "the directory's certificate was not issued by an authority KoreChat trusts. If the directory uses its own authority, " +
			"paste that authority's certificate (or the directory's own certificate, if it signs itself) into \"Directory's certificate\". " +
			"A certificate from a public authority such as Let's Encrypt needs nothing. (" + raw + ")"
	case errors.As(err, &invalid) && invalid.Reason == x509.Expired:
		return fmt.Sprintf("the directory's certificate has expired (it was valid until %s). Renew it on the directory server. (%s)",
			invalid.Cert.NotAfter.Format(time.DateOnly), raw)
	}
	return raw
}
