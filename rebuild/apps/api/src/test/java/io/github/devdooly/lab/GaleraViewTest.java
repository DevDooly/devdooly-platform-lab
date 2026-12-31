package io.github.devdooly.lab;

import static org.assertj.core.api.Assertions.assertThat;
import java.util.List;
import org.junit.jupiter.api.Test;

class GaleraViewTest {
    static final String A = "192.0.2.11:13306", B = "192.0.2.12:13306", C = "192.0.2.13:13306";
    static final String ALL = C + "," + A + "," + B;

    @Test void oneSuccessorAndNoFailbackWhileOwnerIsAlive() {
        var ring = List.of(A, B, C);
        for (int i = 0; i < ring.size(); i++) {
            String old = ring.get(i), next = ring.get((i + 1) % 3);
            String two = next + "," + ring.get((i + 2) % 3);
            for (String local : ring) {
                var full = new GaleraView(local, ALL, 3, true, true);
                assertThat(full.eligible(null)).isEqualTo(local.equals(A));
                assertThat(full.eligible(next)).isEqualTo(local.equals(next));
                var cut = new GaleraView(local, two, 2, true, true);
                assertThat(cut.eligible(old)).isEqualTo(local.equals(next));
                assertThat(cut.eligible(null)).isFalse();
            }
        }
    }

    @Test void refuseUncertainMembership() {
        assertThat(new GaleraView(A, ALL, 3, false, true).eligible(A)).isFalse();
        assertThat(new GaleraView(A, ALL, 3, true, false).eligible(A)).isFalse();
        assertThat(new GaleraView(A, A, 1, true, true).eligible(B)).isFalse();
        assertThat(new GaleraView(A, A + "," + A, 2, true, true).eligible(B)).isFalse();
        assertThat(new GaleraView(A, ALL, 2, true, true).eligible(B)).isFalse();
    }
}
