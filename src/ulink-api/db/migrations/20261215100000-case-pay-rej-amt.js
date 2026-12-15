'use strict';

// The amounts IAS paid and rejected for the claim (PAY_AMT, REJ_AMT). An STP claim gets them at submit or revise
// (totalApprovedAmt, totalRejectedAmt). A non-STP claim gets them later from Get Claim Status, once JD3 approved it
// in IAS. Null: IAS has not given them yet. Plan: Freshdesk "Approved Claim Amount" and "JD3-Approved" (2026-12-15).

module.exports = {
  async up(queryInterface, Sequelize) {
    await queryInterface.addColumn('ulink_cases', 'pay_amt', { type: Sequelize.DECIMAL(14, 2), allowNull: true });
    await queryInterface.addColumn('ulink_cases', 'rej_amt', { type: Sequelize.DECIMAL(14, 2), allowNull: true });
  },

  async down(queryInterface) {
    await queryInterface.removeColumn('ulink_cases', 'rej_amt');
    await queryInterface.removeColumn('ulink_cases', 'pay_amt');
  },
};
